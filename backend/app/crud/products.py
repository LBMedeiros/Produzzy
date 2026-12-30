"""crud.products — split from the former monolithic crud.py."""
import secrets
import unicodedata
from datetime import datetime, timedelta, timezone
from time import perf_counter

from sqlalchemy import Float, String, and_, case, cast, func, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload

from app import models, schemas
from app.services.security_service import get_password_hash, verify_password
from app.crud.base import *  # noqa: F401,F403
from app.crud.categories import get_category_by_id, get_category_by_name

def normalize_product_status(product_status):
    if hasattr(product_status, "value"):
        return product_status.value

    return str(product_status)

def get_product_by_id(
    product_id: int,
    db: Session,
    workspace_id: int | None = None,
    include_deleted: bool = False,
    for_update: bool = False,
):
    query = db.query(models.Product).filter(models.Product.id == product_id)

    if workspace_id is None:
        query = query.filter(models.Product.workspace_id.is_(None))
    else:
        query = query.filter(models.Product.workspace_id == workspace_id)

    if not include_deleted:
        query = query.filter(models.Product.is_active.is_(True))

    if for_update and db.bind is not None and db.bind.dialect.name != "sqlite":
        query = query.with_for_update()

    product = query.first()

    if not product:
        raise NotFound("Produto não encontrado.")

    return product

def get_product_by_name(
    name: str,
    workspace_id: int,
    db: Session,
    only_active: bool = False,
):
    query = (
        db.query(models.Product)
        .filter(models.Product.workspace_id == workspace_id)
        # Case-insensitive: "Café" and "café" count as the same product name.
        .filter(func.lower(models.Product.name) == name.lower())
    )

    if only_active:
        query = query.filter(models.Product.is_active.is_(True))

    return query.first()

def resolve_category_id(name: str, workspace_id: int, db: Session):
    """Best-effort link of a product's category name to its Category row.

    Returns None when no active category with that name exists in the
    workspace (arbitrary strings from non-UI clients stay unlinked).
    """
    category = get_category_by_name(name, db, workspace_id, only_active=True)

    return category.id if category else None

MISSING_MAXIMUM_QUANTITY = "Defina o estoque máximo."
MINIMUM_QUANTITY_TOO_LOW = "O estoque mínimo deve ser pelo menos 1."
MAXIMUM_NOT_ABOVE_MINIMUM = "O estoque máximo deve ser maior que o estoque mínimo."


def stock_limits_error(minimum: int | None, maximum: int | None) -> str | None:
    """Every product needs a stock range: minimum >= 1 and maximum above it.
    Returns the Portuguese message for the first broken rule, or None."""
    if maximum is None:
        return MISSING_MAXIMUM_QUANTITY

    if minimum is None or minimum < 1:
        return MINIMUM_QUANTITY_TOO_LOW

    if maximum <= minimum:
        return MAXIMUM_NOT_ABOVE_MINIMUM

    return None


def validate_stock_limits(minimum: int | None, maximum: int | None):
    error = stock_limits_error(minimum, maximum)

    if error:
        raise ValidationError(error)


def create_product(
    product_data: schemas.ProductCreate,
    db: Session,
    workspace_id: int,
    user_id: int | None = None,
):
    name = product_data.name.strip()
    existing_product = get_product_by_name(
        name,
        workspace_id,
        db,
        only_active=True,
    )

    if existing_product:
        raise ValidationError(ACTIVE_PRODUCT_NAME_EXISTS)

    validate_stock_limits(product_data.minimum_quantity, product_data.maximum_quantity)

    category_name = product_data.category.strip()
    new_product = models.Product(
        workspace_id=workspace_id,
        name=name,
        category=category_name,
        category_id=resolve_category_id(category_name, workspace_id, db),
        quantity=product_data.quantity,
        minimum_quantity=product_data.minimum_quantity,
        maximum_quantity=product_data.maximum_quantity,
    )

    db.add(new_product)
    db.flush()
    create_audit_log(
        db=db,
        workspace_id=workspace_id,
        user_id=user_id,
        action="product.created",
        entity_type="product",
        entity_id=new_product.id,
        metadata={
            "name": new_product.name,
            "category": new_product.category,
        },
    )

    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise ValidationError(ACTIVE_PRODUCT_NAME_EXISTS)

    db.refresh(new_product)

    return new_product

def list_products(
    db: Session,
    workspace_id: int,
    category: str | None = None,
    search: str | None = None,
    product_status: schemas.ProductStatus | str = schemas.ProductStatus.active,
    page: int = 1,
    limit: int = 20,
):
    query = db.query(models.Product).filter(
        models.Product.workspace_id == workspace_id
    )
    status_value = normalize_product_status(product_status)

    if status_value == schemas.ProductStatus.active.value:
        query = query.filter(models.Product.is_active.is_(True))
    elif status_value == schemas.ProductStatus.deleted.value:
        query = query.filter(models.Product.is_active.is_(False))
    elif status_value != schemas.ProductStatus.all.value:
        raise ValidationError("Status de produto inválido.")

    if category:
        query = query.filter(models.Product.category.ilike(f"%{category}%"))

    if search:
        query = query.filter(models.Product.name.ilike(f"%{search}%"))

    # `id` breaks ties (deleted products can share a name) so page boundaries
    # stay stable when the client walks every page.
    query = query.order_by(models.Product.name.asc(), models.Product.id.asc())

    return attach_last_movements(paginate_query(query, page, limit).all(), db)

def attach_last_movements(products: list, db: Session):
    """Set `product.last_movement` to each product's most recent stock
    movement, in one query for the whole page (PostgreSQL DISTINCT ON)."""
    product_ids = [product.id for product in products]

    if not product_ids:
        return products

    latest_movements = (
        db.query(models.StockMovement)
        .options(joinedload(models.StockMovement.user))
        .filter(models.StockMovement.product_id.in_(product_ids))
        .distinct(models.StockMovement.product_id)
        .order_by(
            models.StockMovement.product_id,
            models.StockMovement.created_at.desc(),
            models.StockMovement.id.desc(),
        )
        .all()
    )
    movements_by_product_id = {
        movement.product_id: movement for movement in latest_movements
    }

    for product in products:
        product.last_movement = movements_by_product_id.get(product.id)

    return products

# Upper bound on how many products a single label/QR sheet renders. Each item
# is a PIL render, so this caps CPU/memory per request; it is far above a
# normal print run but well below "render the whole catalog".
PRODUCT_EXPORT_LIMIT = 300

def list_active_products_for_export(db: Session, workspace_id: int):
    return (
        db.query(models.Product)
        .filter(models.Product.workspace_id == workspace_id)
        .filter(models.Product.is_active.is_(True))
        .order_by(models.Product.name.asc())
        .limit(PRODUCT_EXPORT_LIMIT)
        .all()
    )

def list_low_stock_products(
    db: Session,
    workspace_id: int,
    page: int = 1,
    limit: int = 20,
):
    query = (
        db.query(models.Product)
        .filter(models.Product.workspace_id == workspace_id)
        .filter(models.Product.is_active.is_(True))
        .filter(models.Product.quantity > 0)
        .filter(models.Product.quantity < models.Product.minimum_quantity)
        .order_by(models.Product.quantity.asc(), models.Product.id.asc())
    )

    return attach_last_movements(paginate_query(query, page, limit).all(), db)

def update_product(
    product_id: int,
    product_data: schemas.ProductUpdate,
    db: Session,
    workspace_id: int,
    user_id: int | None = None,
):
    product = get_product_by_id(product_id, db, workspace_id)

    update_data = product_data.model_dump(exclude_unset=True)

    if "name" in update_data:
        new_name = update_data["name"].strip()
        existing_product = get_product_by_name(
            new_name,
            workspace_id,
            db,
            only_active=True,
        )

        if existing_product and existing_product.id != product.id:
            raise ValidationError(ANOTHER_ACTIVE_PRODUCT_NAME_EXISTS)

        update_data["name"] = new_name

    if "minimum_quantity" in update_data or "maximum_quantity" in update_data:
        # Any limits change must leave a full, valid range, which also makes a
        # product with pending limits (no maximum yet) get both values.
        validate_stock_limits(
            update_data.get("minimum_quantity", product.minimum_quantity),
            update_data.get("maximum_quantity", product.maximum_quantity),
        )

    if "category" in update_data:
        update_data["category"] = update_data["category"].strip()
        product.category_id = resolve_category_id(
            update_data["category"],
            workspace_id,
            db,
        )

    for field, value in update_data.items():
        setattr(product, field, value)

    create_audit_log(
        db=db,
        workspace_id=workspace_id,
        user_id=user_id,
        action="product.updated",
        entity_type="product",
        entity_id=product.id,
        metadata={
            "name": product.name,
            "fields": sorted(update_data.keys()),
        },
    )

    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise ValidationError(ANOTHER_ACTIVE_PRODUCT_NAME_EXISTS)

    db.refresh(product)

    return product

def set_product_limits(
    limits_data: schemas.ProductLimitsBulkUpdate,
    db: Session,
    workspace_id: int,
    user_id: int,
):
    """Sets the same minimum and maximum on many active products: the chosen
    ids, or every active product of a category (case-insensitive name)."""
    validate_stock_limits(limits_data.minimum_quantity, limits_data.maximum_quantity)

    if (limits_data.product_ids is None) == (limits_data.category is None):
        raise ValidationError("Escolha os produtos ou uma categoria.")

    query = db.query(models.Product).filter(
        models.Product.workspace_id == workspace_id,
        models.Product.is_active.is_(True),
    )

    if limits_data.product_ids is not None:
        product_ids = set(limits_data.product_ids)
        products = query.filter(models.Product.id.in_(product_ids)).all()

        # Ids from another workspace, deleted or unknown: refuse the whole
        # batch instead of silently changing only part of it.
        if len(products) != len(product_ids):
            raise NotFound("Um ou mais produtos não foram encontrados neste workspace.")
    else:
        products = query.filter(
            func.lower(models.Product.category) == limits_data.category.lower()
        ).all()

        if not products:
            raise NotFound("Nenhum produto ativo nessa categoria.")

    for product in products:
        product.minimum_quantity = limits_data.minimum_quantity
        product.maximum_quantity = limits_data.maximum_quantity
        create_audit_log(
            db=db,
            workspace_id=workspace_id,
            user_id=user_id,
            action="product.updated",
            entity_type="product",
            entity_id=product.id,
            metadata={
                "name": product.name,
                "fields": ["maximum_quantity", "minimum_quantity"],
                "source": "bulk_limits",
            },
        )

    create_audit_log(
        db=db,
        workspace_id=workspace_id,
        user_id=user_id,
        action="product.limits_updated",
        entity_type="workspace",
        entity_id=workspace_id,
        metadata={
            "count": len(products),
            "minimum_quantity": limits_data.minimum_quantity,
            "maximum_quantity": limits_data.maximum_quantity,
            "category": limits_data.category,
        },
    )
    db.commit()

    return {
        "updated_count": len(products),
        "minimum_quantity": limits_data.minimum_quantity,
        "maximum_quantity": limits_data.maximum_quantity,
    }

def set_product_image(
    product_id: int,
    image_url: str | None,
    image_public_id: str | None,
    db: Session,
    workspace_id: int,
    user_id: int,
):
    """Sets (or clears, with None) the product photo. Returns the product and
    the previous Cloudinary public id so the caller can delete that file."""
    product = get_product_by_id(product_id, db, workspace_id)
    previous_public_id = product.image_public_id

    product.image_url = image_url
    product.image_public_id = image_public_id
    create_audit_log(
        db=db,
        workspace_id=workspace_id,
        user_id=user_id,
        action="product.image_updated" if image_url else "product.image_removed",
        entity_type="product",
        entity_id=product.id,
        metadata={"name": product.name},
    )

    db.commit()
    db.refresh(product)

    return product, previous_public_id

def list_product_image_ids(workspace_ids, db: Session):
    """Cloudinary ids of every product photo in these workspaces, collected
    before the workspaces are deleted so the files can be removed too."""
    if not workspace_ids:
        return []

    return [
        row[0]
        for row in db.query(models.Product.image_public_id)
        .filter(models.Product.workspace_id.in_(list(workspace_ids)))
        .filter(models.Product.image_public_id.isnot(None))
        .all()
    ]

def delete_product(
    product_id: int,
    db: Session,
    workspace_id: int,
    deleted_by_user_id: int,
):
    product = get_product_by_id(
        product_id,
        db,
        workspace_id,
        include_deleted=True,
    )

    if not product.is_active:
        return product

    product.is_active = False
    product.deleted_at = aware_utc_now()
    product.deleted_by_user_id = deleted_by_user_id
    product.deleted_by_category_id = None
    create_audit_log(
        db=db,
        workspace_id=workspace_id,
        user_id=deleted_by_user_id,
        action="product.deleted",
        entity_type="product",
        entity_id=product.id,
        metadata={"name": product.name},
    )

    db.commit()
    db.refresh(product)

    return product

def restore_product(
    product_id: int,
    db: Session,
    workspace_id: int,
    user_id: int | None = None,
):
    product = get_product_by_id(
        product_id,
        db,
        workspace_id,
        include_deleted=True,
    )

    if product.is_active:
        raise ValidationError("O produto já está ativo.")

    if product.deleted_by_category_id is not None:
        deleted_category = get_category_by_id(
            product.deleted_by_category_id,
            db,
            workspace_id,
            include_deleted=True,
        )

        if not deleted_category.is_active:
            raise ValidationError("Restaure a categoria antes de restaurar este produto.")

    existing_product = get_product_by_name(
        product.name,
        workspace_id,
        db,
        only_active=True,
    )

    if existing_product and existing_product.id != product.id:
        raise ValidationError(ANOTHER_ACTIVE_PRODUCT_NAME_EXISTS)

    product.is_active = True
    product.deleted_at = None
    product.deleted_by_user_id = None
    product.deleted_by_category_id = None
    create_audit_log(
        db=db,
        workspace_id=workspace_id,
        user_id=user_id,
        action="product.restored",
        entity_type="product",
        entity_id=product.id,
        metadata={"name": product.name},
    )

    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise ValidationError(ANOTHER_ACTIVE_PRODUCT_NAME_EXISTS)

    db.refresh(product)

    return product
