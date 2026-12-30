"""Spreadsheet import: preview, creation, categories, re-import, errors,
permissions and photos from links."""
from io import BytesIO

import pytest
from openpyxl import Workbook

from app.services import product_image_service

HEADERS = [
    "Imagem",
    "Nome do produto",
    "Categoria",
    "Quantidade",
    "Estoque mínimo",
    "Estoque máximo",
    "URL da imagem",
]


def xlsx_bytes(rows, headers=HEADERS, intro_sheet=False):
    workbook = Workbook()
    sheet = workbook.active

    if intro_sheet:
        # A "Leia-me" tab without the columns, opened first: the import must
        # skip it and use the tab that has them.
        sheet.title = "Leia-me"
        sheet.append(["Esta planilha lista produtos."])
        sheet = workbook.create_sheet("Produtos")

    sheet.append(headers)

    for row in rows:
        sheet.append(row)

    buffer = BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


def import_file(client, headers, workspace_id, content, filename="produtos.xlsx", dry_run=True):
    return client.post(
        f"/workspaces/{workspace_id}/products/import?dry_run={'true' if dry_run else 'false'}",
        files={"file": (filename, content, "application/octet-stream")},
        headers=headers,
    )


def list_products(client, headers, workspace_id):
    response = client.get(f"/workspaces/{workspace_id}/products?limit=100", headers=headers)
    assert response.status_code == 200, response.text
    return {item["name"]: item for item in response.json()}


SAMPLE_ROWS = [
    [None, "Aranhas (EN-001)", "Desbravadores - Estudos da Natureza", 3, 1, 10, "https://example.com/en001.png"],
    [None, "Astronomia (EN-002)", "Desbravadores - Estudos da Natureza", None, 2, 20, "https://example.com/en002.png"],
    [None, "Origami (AM-001)", "Aventureiros - Artes Manuais", 2, 5, 50, None],
]


def test_preview_saves_nothing(client, user_factory, workspace_factory):
    owner = user_factory()
    workspace = workspace_factory(owner["headers"])

    response = import_file(client, owner["headers"], workspace["id"], xlsx_bytes(SAMPLE_ROWS))

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["dry_run"] is True
    assert body["total_rows"] == 3
    assert body["create_count"] == 3
    assert body["existing_count"] == 0
    assert body["error_count"] == 0
    assert body["image_count"] == 2
    assert body["new_categories"] == [
        "Desbravadores - Estudos da Natureza",
        "Aventureiros - Artes Manuais",
    ]
    assert [item["row"] for item in body["items"]] == [2, 3, 4]
    assert all(item["product_id"] is None for item in body["items"])
    assert list_products(client, owner["headers"], workspace["id"]) == {}


def test_import_creates_products_categories_and_audit(client, user_factory, workspace_factory):
    owner = user_factory()
    workspace = workspace_factory(owner["headers"])
    client.post(
        f"/workspaces/{workspace['id']}/categories",
        json={"name": "Aventureiros - Artes Manuais"},
        headers=owner["headers"],
    )

    response = import_file(
        client,
        owner["headers"],
        workspace["id"],
        xlsx_bytes(SAMPLE_ROWS, intro_sheet=True),
        dry_run=False,
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["create_count"] == 3
    # The existing category is reused, only the missing one is created.
    assert body["new_categories"] == ["Desbravadores - Estudos da Natureza"]
    assert all(item["product_id"] for item in body["items"])
    assert [item["needs_image"] for item in body["items"]] == [True, True, False]

    products = list_products(client, owner["headers"], workspace["id"])
    assert set(products) == {"Aranhas (EN-001)", "Astronomia (EN-002)", "Origami (AM-001)"}
    assert products["Aranhas (EN-001)"]["quantity"] == 3
    assert products["Aranhas (EN-001)"]["minimum_quantity"] == 1
    assert products["Aranhas (EN-001)"]["maximum_quantity"] == 10
    # A blank quantity cell becomes 0.
    assert products["Astronomia (EN-002)"]["quantity"] == 0
    assert products["Astronomia (EN-002)"]["maximum_quantity"] == 20
    assert all(product["category_id"] for product in products.values())

    categories = client.get(
        f"/workspaces/{workspace['id']}/categories", headers=owner["headers"]
    ).json()
    assert sorted(category["name"] for category in categories) == [
        "Aventureiros - Artes Manuais",
        "Desbravadores - Estudos da Natureza",
    ]

    logs = client.get(
        f"/workspaces/{workspace['id']}/audit-logs?limit=100", headers=owner["headers"]
    ).json()
    actions = [log["action"] for log in logs]
    assert actions.count("product.created") == 3
    assert actions.count("category.created") == 2
    summary = next(log for log in logs if log["action"] == "product.imported")
    assert summary["metadata"]["created"] == 3
    assert summary["metadata"]["categories_created"] == 1


def test_reimport_skips_existing_and_lists_missing_photos(
    client, user_factory, workspace_factory
):
    owner = user_factory()
    workspace = workspace_factory(owner["headers"])
    content = xlsx_bytes(SAMPLE_ROWS)
    first = import_file(client, owner["headers"], workspace["id"], content, dry_run=False)
    assert first.status_code == 200, first.text
    client.post(
        f"/workspaces/{workspace['id']}/products/{first.json()['items'][0]['product_id']}/stock",
        json={"movement_type": "entrada", "quantity": 5, "reason": "Compra"},
        headers=owner["headers"],
    )

    second = import_file(client, owner["headers"], workspace["id"], content, dry_run=False)

    assert second.status_code == 200, second.text
    body = second.json()
    assert body["create_count"] == 0
    assert body["existing_count"] == 3
    assert body["new_categories"] == []
    # Photos never uploaded are still pending; rows without a link are not.
    assert [item["needs_image"] for item in body["items"]] == [True, True, False]
    products = list_products(client, owner["headers"], workspace["id"])
    assert len(products) == 3
    # Existing products are left untouched (stock came from the real entry).
    assert products["Aranhas (EN-001)"]["quantity"] == 8


def test_invalid_rows_are_reported_and_valid_ones_imported(
    client, user_factory, workspace_factory
):
    owner = user_factory()
    workspace = workspace_factory(owner["headers"])
    rows = [
        [None, "Válido", "Geral", 1, 1, 5, None],
        [None, "válido", "Geral", 1, 1, 5, None],
        [None, "Sem categoria", None, 1, 1, 5, None],
        [None, None, "Geral", 1, 1, 5, None],
        [None, "Negativo", "Geral", -1, 1, 5, None],
        [None, "Fracionado", "Geral", 1.5, 1, 5, None],
        [None, "Texto", "Geral", "muito", 1, 5, None],
        [None, "Link ruim", "Geral", 1, 1, 5, "javascript:alert(1)"],
        [None, "X" * 101, "Geral", 1, 1, 5, None],
        [None, "Sem máximo", "Geral", 1, 1, None, None],
        [None, "Mínimo zero", "Geral", 1, 0, 5, None],
        [None, "Máximo baixo", "Geral", 1, 5, 5, None],
        [None, None, None, None, None, None, None],
    ]

    response = import_file(
        client, owner["headers"], workspace["id"], xlsx_bytes(rows), dry_run=False
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["create_count"] == 1
    # The fully blank line is ignored, not counted as an error.
    assert body["error_count"] == 11
    messages = {item["row"]: item["message"] for item in body["items"] if item["status"] == "error"}
    assert "linha 2" in messages[3]
    assert messages[4] == "Categoria em branco."
    assert messages[5] == "Nome em branco."
    assert "negativo" in messages[6]
    assert "inteiro" in messages[7]
    assert "inteiro" in messages[8]
    assert "URL da imagem" in messages[9]
    assert "100 caracteres" in messages[10]
    assert messages[11] == "Defina o estoque máximo."
    assert messages[12] == "O estoque mínimo deve ser pelo menos 1."
    assert messages[13] == "O estoque máximo deve ser maior que o estoque mínimo."
    assert set(list_products(client, owner["headers"], workspace["id"])) == {"Válido"}


def test_csv_with_semicolons_and_accents(client, user_factory, workspace_factory):
    owner = user_factory()
    workspace = workspace_factory(owner["headers"])
    content = (
        "nome;CATEGORIA;Qtd;Mínimo;Máximo;Foto\n"
        "Café torrado;Mercearia;4;2;12;https://example.com/cafe.png\n"
    ).encode("cp1252")

    response = import_file(
        client, owner["headers"], workspace["id"], content, filename="lista.csv", dry_run=False
    )

    assert response.status_code == 200, response.text
    item = response.json()["items"][0]
    assert item["status"] == "create"
    assert item["image_url"] == "https://example.com/cafe.png"
    product = list_products(client, owner["headers"], workspace["id"])["Café torrado"]
    assert product["category"] == "Mercearia"
    assert product["quantity"] == 4
    assert product["minimum_quantity"] == 2
    assert product["maximum_quantity"] == 12


@pytest.mark.parametrize(
    ("content", "filename", "detail"),
    [
        (b"", "produtos.xlsx", "vazio"),
        (b"Produto,Valor\nCaneta,2\n", "produtos.csv", "Categoria"),
        (b"%PDF-1.4", "produtos.pdf", ".xlsx ou .csv"),
        (b"PK\x03\x04 not really a zip", "produtos.xlsx", "Não foi possível ler"),
    ],
)
def test_unreadable_files_return_400(
    client, user_factory, workspace_factory, content, filename, detail
):
    owner = user_factory()
    workspace = workspace_factory(owner["headers"])

    response = import_file(client, owner["headers"], workspace["id"], content, filename=filename)

    assert response.status_code == 400
    assert detail in response.json()["detail"]


def test_sheet_without_required_columns_returns_400(client, user_factory, workspace_factory):
    owner = user_factory()
    workspace = workspace_factory(owner["headers"])

    response = import_file(
        client,
        owner["headers"],
        workspace["id"],
        xlsx_bytes([["Caneta", 2]], headers=["Produto?", "Valor"]),
    )

    assert response.status_code == 400
    assert "Nome" in response.json()["detail"]


def test_sheet_without_maximum_column_only_blocks_new_products(
    client, user_factory, workspace_factory
):
    owner = user_factory()
    workspace = workspace_factory(owner["headers"])
    import_file(client, owner["headers"], workspace["id"], xlsx_bytes(SAMPLE_ROWS[:1]), dry_run=False)
    headers = ["Nome", "Categoria", "Estoque mínimo"]

    response = import_file(
        client,
        owner["headers"],
        workspace["id"],
        xlsx_bytes([["Aranhas (EN-001)", "Outra", 1], ["Novo item", "Geral", 2]], headers=headers),
    )

    assert response.status_code == 200, response.text
    body = response.json()
    # The existing product is fine (it is not changed); the new one has no
    # maximum, so it can't be created.
    assert body["existing_count"] == 1
    assert body["create_count"] == 0
    assert body["items"][1]["message"] == "Defina o estoque máximo."


def test_row_limit(client, user_factory, workspace_factory, monkeypatch):
    from app.services import product_import_service

    monkeypatch.setattr(product_import_service, "MAX_IMPORT_ROWS", 2)
    owner = user_factory()
    workspace = workspace_factory(owner["headers"])

    response = import_file(client, owner["headers"], workspace["id"], xlsx_bytes(SAMPLE_ROWS))

    assert response.status_code == 400
    assert "no máximo 2" in response.json()["detail"]


@pytest.mark.parametrize("role", ["employee", "requester", "viewer"])
def test_only_product_managers_can_import(
    client, user_factory, workspace_factory, workspace_member_factory, role
):
    owner = user_factory()
    workspace = workspace_factory(owner["headers"])
    member = workspace_member_factory(owner["headers"], workspace["id"], role)

    response = import_file(
        client, member["headers"], workspace["id"], xlsx_bytes(SAMPLE_ROWS), dry_run=False
    )

    assert response.status_code == 403
    assert list_products(client, owner["headers"], workspace["id"]) == {}


def test_manager_can_import(client, user_factory, workspace_factory, workspace_member_factory):
    owner = user_factory()
    workspace = workspace_factory(owner["headers"])
    manager = workspace_member_factory(owner["headers"], workspace["id"], "manager")

    response = import_file(
        client, manager["headers"], workspace["id"], xlsx_bytes(SAMPLE_ROWS), dry_run=False
    )

    assert response.status_code == 200, response.text
    assert len(list_products(client, owner["headers"], workspace["id"])) == 3


def test_cannot_import_into_another_workspace(client, user_factory, workspace_factory):
    owner = user_factory()
    workspace = workspace_factory(owner["headers"])
    outsider = user_factory()

    response = import_file(
        client, outsider["headers"], workspace["id"], xlsx_bytes(SAMPLE_ROWS), dry_run=False
    )

    assert response.status_code in {403, 404}
    assert list_products(client, owner["headers"], workspace["id"]) == {}


@pytest.fixture()
def url_storage(monkeypatch):
    """Fake Cloudinary for photos fetched from a link."""
    state = {"uploads": [], "deleted": []}

    def upload_from_url(url, workspace_id, product_id):
        public_id = f"products/ws{workspace_id}_p{product_id}_{len(state['uploads'])}"
        state["uploads"].append((public_id, url))
        return product_image_service.ProductImageUploadResult(
            url=f"https://res.cloudinary.com/demo/image/upload/{public_id}.webp",
            public_id=public_id,
        )

    monkeypatch.setattr(product_image_service, "upload_product_image_from_url", upload_from_url)
    monkeypatch.setattr(
        product_image_service,
        "delete_product_image",
        lambda public_id: state["deleted"].append(public_id) if public_id else None,
    )
    return state


def create_product(client, headers, workspace_id, name="Lenço"):
    response = client.post(
        f"/workspaces/{workspace_id}/products",
        json={
            "name": name,
            "category": "Uniforme",
            "quantity": 1,
            "minimum_quantity": 1,
            "maximum_quantity": 10,
        },
        headers=headers,
    )
    assert response.status_code == 201, response.text
    return response.json()


def set_image_url(client, headers, workspace_id, product_id, url):
    return client.post(
        f"/workspaces/{workspace_id}/products/{product_id}/image-url",
        json={"url": url},
        headers=headers,
    )


def test_image_from_url_sets_and_replaces_photo(
    client, user_factory, workspace_factory, url_storage
):
    owner = user_factory()
    workspace = workspace_factory(owner["headers"])
    product = create_product(client, owner["headers"], workspace["id"])

    first = set_image_url(
        client, owner["headers"], workspace["id"], product["id"], " https://example.com/a.png "
    )
    assert first.status_code == 200, first.text
    assert first.json()["image_url"].endswith(".webp")
    assert url_storage["uploads"][0][1] == "https://example.com/a.png"

    second = set_image_url(
        client, owner["headers"], workspace["id"], product["id"], "https://example.com/b.png"
    )
    assert second.status_code == 200, second.text
    assert url_storage["deleted"] == [url_storage["uploads"][0][0]]

    logs = client.get(
        f"/workspaces/{workspace['id']}/audit-logs?limit=100", headers=owner["headers"]
    ).json()
    assert [log["action"] for log in logs].count("product.image_updated") == 2


@pytest.mark.parametrize("url", ["ftp://example.com/a.png", "javascript:alert(1)", "", "x" * 501])
def test_image_from_url_rejects_bad_links(
    client, user_factory, workspace_factory, url_storage, url
):
    owner = user_factory()
    workspace = workspace_factory(owner["headers"])
    product = create_product(client, owner["headers"], workspace["id"])

    response = set_image_url(client, owner["headers"], workspace["id"], product["id"], url)

    assert response.status_code == 422
    assert url_storage["uploads"] == []


def test_image_from_url_permissions_and_workspace(
    client, user_factory, workspace_factory, workspace_member_factory, url_storage
):
    owner = user_factory()
    workspace = workspace_factory(owner["headers"])
    product = create_product(client, owner["headers"], workspace["id"])
    employee = workspace_member_factory(owner["headers"], workspace["id"], "employee")
    other_owner = user_factory()
    other_workspace = workspace_factory(other_owner["headers"], name="Outro")

    denied = set_image_url(
        client, employee["headers"], workspace["id"], product["id"], "https://example.com/a.png"
    )
    assert denied.status_code == 403

    # A product id from another workspace is not found in this one.
    cross = set_image_url(
        client,
        other_owner["headers"],
        other_workspace["id"],
        product["id"],
        "https://example.com/a.png",
    )
    assert cross.status_code == 404
    assert url_storage["uploads"] == []


def test_image_from_url_without_storage_configured(
    client, user_factory, workspace_factory, monkeypatch
):
    def not_configured(url, workspace_id, product_id):
        raise product_image_service.ProductImageStorageNotConfiguredError(
            "Upload de foto de produto ainda não configurado."
        )

    monkeypatch.setattr(product_image_service, "upload_product_image_from_url", not_configured)
    owner = user_factory()
    workspace = workspace_factory(owner["headers"])
    product = create_product(client, owner["headers"], workspace["id"])

    response = set_image_url(
        client, owner["headers"], workspace["id"], product["id"], "https://example.com/a.png"
    )

    assert response.status_code == 503
    assert response.json()["detail"] == "Upload de foto de produto ainda não configurado."
