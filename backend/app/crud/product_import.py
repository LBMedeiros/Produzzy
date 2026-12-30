"""Bulk product import from a parsed spreadsheet.

Rows with an error, or whose name repeats an earlier row, are reported and
skipped; so are new products without a valid stock range (minimum >= 1,
maximum above it). A row whose name matches an active product is left untouched (no
quantity change), so re-importing the same file only adds what is missing and
lets the caller finish photos an earlier import didn't get to.
"""
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import models
from app.crud.base import ValidationError, create_audit_log
from app.crud.products import stock_limits_error

IMPORT_CONFLICT = (
    "Os produtos ou categorias mudaram durante a importação. Tente importar de novo."
)


def import_products(
    rows,
    db: Session,
    workspace_id: int,
    user_id: int,
    dry_run: bool = True,
):
    existing_products = {
        product.name.lower(): product
        for product in db.query(models.Product).filter(
            models.Product.workspace_id == workspace_id,
            models.Product.is_active.is_(True),
        )
    }
    existing_categories = {
        category.name.lower(): category
        for category in db.query(models.Category).filter(
            models.Category.workspace_id == workspace_id,
            models.Category.is_active.is_(True),
        )
    }

    items = []
    first_row_by_name = {}
    # Category spelling per lowercase name: an existing category's own name,
    # otherwise the first spelling in the file.
    category_names = {}
    new_category_names = []

    for row in rows:
        item = {
            "row": row.row_number,
            "name": row.name,
            "category": row.category,
            "quantity": row.quantity,
            "minimum_quantity": row.minimum_quantity,
            "maximum_quantity": row.maximum_quantity,
            "image_url": row.image_url,
            "status": "error",
            "message": row.error,
            "product_id": None,
            "needs_image": False,
        }
        items.append(item)

        if row.error:
            continue

        name_key = row.name.lower()

        if name_key in first_row_by_name:
            item["message"] = (
                f"Nome repetido na planilha (já aparece na linha {first_row_by_name[name_key]})."
            )
            continue

        first_row_by_name[name_key] = row.row_number
        existing = existing_products.get(name_key)

        if existing:
            item.update(
                status="exists",
                message="Já existe um produto com esse nome; ele não foi alterado.",
                product_id=existing.id,
                category=existing.category,
                needs_image=bool(row.image_url and not existing.image_url),
            )
            continue

        limits_error = stock_limits_error(row.minimum_quantity, row.maximum_quantity)

        if limits_error:
            item["message"] = limits_error
            continue

        category_key = row.category.lower()

        if category_key not in category_names:
            if category_key in existing_categories:
                category_names[category_key] = existing_categories[category_key].name
            else:
                category_names[category_key] = row.category
                new_category_names.append(row.category)

        item.update(
            status="create",
            message=None,
            category=category_names[category_key],
            needs_image=bool(row.image_url),
        )

    to_create = [item for item in items if item["status"] == "create"]

    if not dry_run and to_create:
        try:
            category_ids = {
                key: category.id for key, category in existing_categories.items()
            }

            for category_name in new_category_names:
                category = models.Category(
                    workspace_id=workspace_id,
                    name=category_name,
                )
                db.add(category)
                db.flush()
                category_ids[category_name.lower()] = category.id
                create_audit_log(
                    db=db,
                    workspace_id=workspace_id,
                    user_id=user_id,
                    action="category.created",
                    entity_type="category",
                    entity_id=category.id,
                    metadata={"name": category.name, "source": "import"},
                )

            for item in to_create:
                product = models.Product(
                    workspace_id=workspace_id,
                    name=item["name"],
                    category=item["category"],
                    category_id=category_ids.get(item["category"].lower()),
                    quantity=item["quantity"],
                    minimum_quantity=item["minimum_quantity"],
                    maximum_quantity=item["maximum_quantity"],
                )
                db.add(product)
                db.flush()
                item["product_id"] = product.id
                create_audit_log(
                    db=db,
                    workspace_id=workspace_id,
                    user_id=user_id,
                    action="product.created",
                    entity_type="product",
                    entity_id=product.id,
                    metadata={
                        "name": product.name,
                        "category": product.category,
                        "source": "import",
                    },
                )

            create_audit_log(
                db=db,
                workspace_id=workspace_id,
                user_id=user_id,
                action="product.imported",
                entity_type="workspace",
                entity_id=workspace_id,
                metadata={
                    "created": len(to_create),
                    "existing": sum(1 for item in items if item["status"] == "exists"),
                    "errors": sum(1 for item in items if item["status"] == "error"),
                    "categories_created": len(new_category_names),
                },
            )
            db.commit()
        except IntegrityError:
            db.rollback()
            raise ValidationError(IMPORT_CONFLICT)

    return {
        "dry_run": dry_run,
        "total_rows": len(items),
        "create_count": len(to_create),
        "existing_count": sum(1 for item in items if item["status"] == "exists"),
        "error_count": sum(1 for item in items if item["status"] == "error"),
        "image_count": sum(1 for item in items if item["needs_image"]),
        "new_categories": new_category_names,
        "items": items,
    }


__all__ = ["import_products", "IMPORT_CONFLICT"]
