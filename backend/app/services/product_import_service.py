"""Reads a product spreadsheet (.xlsx or .csv) into validated rows.

Only parsing lives here: no database access. Each row comes back with its
spreadsheet line number and either clean values or an error message, so the
caller can import the valid rows and report the rest.

Columns are found by header name, case- and accent-insensitive, so a sheet
exported from anywhere works as long as it has at least "Nome" and
"Categoria". Extra columns are ignored. New products also need "Estoque
mínimo" and "Estoque máximo"; that rule lives in the import itself, since rows
for products that already exist don't change anything.
"""
import csv
import io
import unicodedata
from dataclasses import dataclass
from urllib.parse import urlparse

MAX_IMPORT_FILE_BYTES = 10 * 1024 * 1024
MAX_IMPORT_ROWS = 2000
MAX_IMAGE_URL_LENGTH = 500
MAX_QUANTITY = 1_000_000_000

# Header aliases per field, in priority order: the first one present wins.
# "url da imagem" comes before "imagem" because a sheet can have both (a
# picture column, which reads empty, next to the link).
HEADER_ALIASES = {
    "name": ("nome do produto", "nome", "produto"),
    "category": ("categoria",),
    "quantity": ("quantidade", "quantidade inicial", "estoque", "qtd"),
    "minimum_quantity": (
        "estoque minimo",
        "quantidade minima",
        "minimo",
        "estoque min",
    ),
    "maximum_quantity": (
        "estoque maximo",
        "quantidade maxima",
        "maximo",
        "estoque max",
    ),
    "image_url": (
        "url da imagem",
        "url da foto",
        "link da imagem",
        "link da foto",
        "imagem",
        "foto",
    ),
}
REQUIRED_FIELDS = ("name", "category")


class ProductImportFileError(ValueError):
    """The file as a whole can't be read (format, size, headers, rows)."""


@dataclass
class ParsedRow:
    row_number: int
    name: str | None
    category: str | None
    quantity: int
    minimum_quantity: int
    image_url: str | None
    # None when the cell (or the column) is blank: only rows that create a
    # product need it, so the import decides whether that is an error.
    maximum_quantity: int | None = None
    error: str | None = None


def normalize_header(value) -> str:
    text = "" if value is None else str(value)
    text = unicodedata.normalize("NFKD", text)
    text = "".join(char for char in text if not unicodedata.combining(char))

    return " ".join(text.lower().replace("_", " ").split())


def map_headers(header_row) -> dict[str, int] | None:
    """Field -> column index, or None when a required column is missing."""
    positions = {}

    for index, value in enumerate(header_row):
        normalized = normalize_header(value)

        if normalized and normalized not in positions:
            positions[normalized] = index

    columns = {}

    for field, aliases in HEADER_ALIASES.items():
        for alias in aliases:
            if alias in positions:
                columns[field] = positions[alias]
                break

    if any(field not in columns for field in REQUIRED_FIELDS):
        return None

    return columns


def cell_text(value) -> str:
    if value is None:
        return ""

    if isinstance(value, float) and value.is_integer():
        value = int(value)

    return str(value).strip()


def parse_quantity(value, label: str) -> int:
    text = cell_text(value)

    if not text:
        return 0

    try:
        number = float(text.replace(",", "."))
    except ValueError:
        raise ValueError(f"{label} deve ser um número inteiro.")

    if not number.is_integer():
        raise ValueError(f"{label} deve ser um número inteiro.")

    number = int(number)

    if number < 0:
        raise ValueError(f"{label} não pode ser negativo.")

    if number > MAX_QUANTITY:
        raise ValueError(f"{label} acima do limite permitido.")

    return number


def is_valid_image_url(url: str) -> bool:
    if len(url) > MAX_IMAGE_URL_LENGTH:
        return False

    parsed = urlparse(url)

    return parsed.scheme in {"http", "https"} and bool(parsed.netloc)


def parse_row(values, columns: dict[str, int], row_number: int) -> ParsedRow:
    def get(field):
        index = columns.get(field)

        if index is None or index >= len(values):
            return None

        return values[index]

    name = cell_text(get("name")) or None
    category = cell_text(get("category")) or None
    image_url = cell_text(get("image_url")) or None
    row = ParsedRow(
        row_number=row_number,
        name=name,
        category=category,
        quantity=0,
        minimum_quantity=0,
        image_url=image_url,
    )

    if not name:
        row.error = "Nome em branco."
    elif len(name) > 100:
        row.error = "Nome com mais de 100 caracteres."
    elif not category:
        row.error = "Categoria em branco."
    elif len(category) > 100:
        row.error = "Categoria com mais de 100 caracteres."
    elif image_url and not is_valid_image_url(image_url):
        row.error = "URL da imagem inválida (use um link http:// ou https://)."

    if row.error:
        return row

    try:
        row.quantity = parse_quantity(get("quantity"), "Quantidade")
        row.minimum_quantity = parse_quantity(
            get("minimum_quantity"),
            "Estoque mínimo",
        )

        if cell_text(get("maximum_quantity")):
            row.maximum_quantity = parse_quantity(
                get("maximum_quantity"),
                "Estoque máximo",
            )
    except ValueError as error:
        row.error = str(error)

    return row


def rows_from_table(table_rows) -> list[ParsedRow]:
    """`table_rows` yields (row_number, values); the first non-empty row is
    the header."""
    columns = None
    parsed = []

    for row_number, values in table_rows:
        values = list(values)

        if not any(cell_text(value) for value in values):
            continue

        if columns is None:
            columns = map_headers(values)

            if columns is None:
                return None

            continue

        if len(parsed) >= MAX_IMPORT_ROWS:
            raise ProductImportFileError(
                f"A planilha pode ter no máximo {MAX_IMPORT_ROWS} produtos por importação."
            )

        parsed.append(parse_row(values, columns, row_number))

    return parsed if columns is not None else None


def read_xlsx(content: bytes) -> list[ParsedRow]:
    # openpyxl uses defusedxml automatically when it is installed (it is, in
    # requirements.txt), which guards against malicious XML in the file.
    from openpyxl import load_workbook

    try:
        workbook = load_workbook(io.BytesIO(content), read_only=True, data_only=True)
    except Exception as error:
        raise ProductImportFileError(
            "Não foi possível ler a planilha. Envie um arquivo .xlsx ou .csv."
        ) from error

    try:
        # The active sheet first, then the others: a workbook can open on a
        # "Leia-me" tab with the products on another one.
        sheets = list(workbook.worksheets)
        active = workbook.active

        if active in sheets:
            sheets.remove(active)
            sheets.insert(0, active)

        for sheet in sheets:
            rows = rows_from_table(
                (index, values)
                for index, values in enumerate(sheet.iter_rows(values_only=True), start=1)
            )

            if rows is not None:
                return rows
    finally:
        workbook.close()

    raise ProductImportFileError(
        'Nenhuma aba da planilha tem as colunas "Nome" e "Categoria".'
    )


def decode_csv(content: bytes) -> str:
    for encoding in ("utf-8-sig", "cp1252"):
        try:
            return content.decode(encoding)
        except UnicodeDecodeError:
            continue

    raise ProductImportFileError("Não foi possível ler o arquivo CSV.")


def read_csv(content: bytes) -> list[ParsedRow]:
    text = decode_csv(content)

    try:
        dialect = csv.Sniffer().sniff(text[:4096], delimiters=";,\t")
    except csv.Error:
        dialect = csv.excel

    reader = csv.reader(io.StringIO(text), dialect)
    rows = rows_from_table(
        (index, values) for index, values in enumerate(reader, start=1)
    )

    if rows is None:
        raise ProductImportFileError(
            'O arquivo precisa ter as colunas "Nome" e "Categoria" na primeira linha.'
        )

    return rows


def parse_product_file(filename: str | None, content: bytes) -> list[ParsedRow]:
    if not content:
        raise ProductImportFileError("O arquivo está vazio.")

    if len(content) > MAX_IMPORT_FILE_BYTES:
        raise ProductImportFileError("O arquivo deve ter no máximo 10 MB.")

    name = (filename or "").lower()

    # .xlsx files are zip archives; trust the content over the extension.
    if content[:2] == b"PK" or name.endswith(".xlsx"):
        rows = read_xlsx(content)
    elif name.endswith((".csv", ".txt")) or not name:
        rows = read_csv(content)
    else:
        raise ProductImportFileError("Envie um arquivo .xlsx ou .csv.")

    if not rows:
        raise ProductImportFileError("A planilha não tem nenhum produto.")

    return rows
