from typing import Optional

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, status
from sqlalchemy.orm import Session

from app.dependencies import get_db, get_current_user
from app import crud, schemas, models
from app.services import product_image_service, product_import_service



router = APIRouter(
    prefix="/workspaces/{workspace_id}/products",
    tags=["Products"],
)


@router.post(
    "",
    response_model=schemas.ProductResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_product(
    workspace_id: int,
    product_data: schemas.ProductCreate,
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    crud.require_workspace_role(
        workspace_id,
        current_user,
        db,
        crud.PRODUCT_WRITE_ROLES,
    )

    return crud.create_product(
        product_data,
        db,
        workspace_id,
        user_id=current_user.id,
    )


@router.post("/import", response_model=schemas.ProductImportResult)
async def import_products(
    workspace_id: int,
    file: UploadFile = File(...),
    dry_run: bool = Query(default=True),
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Creates products (and missing categories) from a .xlsx or .csv file.

    With `dry_run` (the default) nothing is saved: the response previews what
    would be created, what already exists and which rows have errors. Photos
    are not uploaded here; rows with `needs_image` list the links the client
    sends to `/{product_id}/image-url`.
    """
    crud.require_workspace_role(
        workspace_id,
        current_user,
        db,
        crud.PRODUCT_WRITE_ROLES,
    )
    content = await file.read(product_import_service.MAX_IMPORT_FILE_BYTES + 1)

    try:
        rows = product_import_service.parse_product_file(file.filename, content)
    except product_import_service.ProductImportFileError as error:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(error),
        ) from error

    return crud.import_products(
        rows,
        db,
        workspace_id,
        user_id=current_user.id,
        dry_run=dry_run,
    )


@router.post("/limits", response_model=schemas.ProductLimitsBulkResult)
def set_product_limits(
    workspace_id: int,
    limits_data: schemas.ProductLimitsBulkUpdate,
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Same minimum and maximum stock for the chosen products, or for every
    active product of a category."""
    crud.require_workspace_role(
        workspace_id,
        current_user,
        db,
        crud.PRODUCT_WRITE_ROLES,
    )

    return crud.set_product_limits(
        limits_data,
        db,
        workspace_id,
        user_id=current_user.id,
    )


@router.get("", response_model=list[schemas.ProductResponse])
def list_products(
    workspace_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
    category: Optional[str] = None,
    search: Optional[str] = None,
    product_status: schemas.ProductStatus = Query(
        default=schemas.ProductStatus.active,
        alias="status",
    ),
    page: int = Query(default=1, ge=1),
    limit: int = Query(default=20, ge=1, le=100),
):
    crud.require_workspace_role(
        workspace_id,
        current_user,
        db,
        crud.READ_ROLES,
    )

    return crud.list_products(
        db=db,
        workspace_id=workspace_id,
        category=category,
        search=search,
        product_status=product_status,
        page=page,
        limit=limit,
    )


@router.get("/low-stock", response_model=list[schemas.ProductResponse])
def list_low_stock_products(
    workspace_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
    page: int = Query(default=1, ge=1),
    limit: int = Query(default=20, ge=1, le=100),
):
    crud.require_workspace_role(
        workspace_id,
        current_user,
        db,
        crud.READ_ROLES,
    )

    return crud.list_low_stock_products(db, workspace_id, page, limit)


@router.get("/{product_id}", response_model=schemas.ProductResponse)
def get_workspace_product(
    workspace_id: int,
    product_id: int,
    include_deleted: bool = Query(default=False),
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    crud.require_workspace_role(
        workspace_id,
        current_user,
        db,
        crud.READ_ROLES,
    )

    return crud.get_product_by_id(
        product_id,
        db,
        workspace_id,
        include_deleted=include_deleted,
    )


@router.patch("/{product_id}", response_model=schemas.ProductResponse)
def update_product(
    workspace_id: int,
    product_id: int,
    product_data: schemas.ProductUpdate,
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    crud.require_workspace_role(
        workspace_id,
        current_user,
        db,
        crud.PRODUCT_WRITE_ROLES,
    )

    return crud.update_product(
        product_id,
        product_data,
        db,
        workspace_id,
        user_id=current_user.id,
    )


@router.delete("/{product_id}", response_model=schemas.ProductResponse)
def delete_product(
    workspace_id: int,
    product_id: int,
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    crud.require_workspace_role(
        workspace_id,
        current_user,
        db,
        crud.PRODUCT_WRITE_ROLES,
    )
    return crud.delete_product(
        product_id,
        db,
        workspace_id,
        deleted_by_user_id=current_user.id,
    )


def raise_product_image_storage_error(error: Exception):
    if isinstance(error, product_image_service.ProductImageStorageNotConfiguredError):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(error),
        ) from error

    raise HTTPException(
        status_code=status.HTTP_502_BAD_GATEWAY,
        detail=str(error),
    ) from error


@router.post("/{product_id}/image", response_model=schemas.ProductResponse)
async def upload_product_image(
    workspace_id: int,
    product_id: int,
    file: UploadFile = File(...),
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    crud.require_workspace_role(
        workspace_id,
        current_user,
        db,
        crud.PRODUCT_WRITE_ROLES,
    )
    # 404 before uploading anything for a product outside this workspace.
    crud.get_product_by_id(product_id, db, workspace_id)

    try:
        content = await product_image_service.prepare_product_image(file)
    except product_image_service.ProductImageValidationError as error:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(error),
        ) from error

    try:
        uploaded = product_image_service.upload_product_image(
            content,
            workspace_id,
            product_id,
        )
    except (
        product_image_service.ProductImageStorageNotConfiguredError,
        product_image_service.ProductImageStorageError,
    ) as error:
        raise_product_image_storage_error(error)

    return save_uploaded_product_image(
        uploaded,
        product_id,
        workspace_id,
        current_user,
        db,
    )


@router.post("/{product_id}/image-url", response_model=schemas.ProductResponse)
def set_product_image_from_url(
    workspace_id: int,
    product_id: int,
    image_data: schemas.ProductImageFromUrl,
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Sets the product photo from a public link (used by the spreadsheet
    import). Cloudinary downloads the image, not this server."""
    crud.require_workspace_role(
        workspace_id,
        current_user,
        db,
        crud.PRODUCT_WRITE_ROLES,
    )
    crud.get_product_by_id(product_id, db, workspace_id)

    try:
        uploaded = product_image_service.upload_product_image_from_url(
            image_data.url,
            workspace_id,
            product_id,
        )
    except (
        product_image_service.ProductImageStorageNotConfiguredError,
        product_image_service.ProductImageStorageError,
    ) as error:
        raise_product_image_storage_error(error)

    return save_uploaded_product_image(
        uploaded,
        product_id,
        workspace_id,
        current_user,
        db,
    )


def save_uploaded_product_image(uploaded, product_id, workspace_id, current_user, db):
    """Links an uploaded photo to the product and removes the one it replaces.
    If the database step fails, the new file is removed instead."""
    try:
        product, previous_public_id = crud.set_product_image(
            product_id,
            uploaded.url,
            uploaded.public_id,
            db,
            workspace_id,
            user_id=current_user.id,
        )
    except Exception:
        product_image_service.delete_product_image_quietly(uploaded.public_id)
        raise

    if previous_public_id and previous_public_id != uploaded.public_id:
        product_image_service.delete_product_image_quietly(previous_public_id)

    return product


@router.delete("/{product_id}/image", response_model=schemas.ProductResponse)
def remove_product_image(
    workspace_id: int,
    product_id: int,
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    crud.require_workspace_role(
        workspace_id,
        current_user,
        db,
        crud.PRODUCT_WRITE_ROLES,
    )
    product, previous_public_id = crud.set_product_image(
        product_id,
        None,
        None,
        db,
        workspace_id,
        user_id=current_user.id,
    )
    product_image_service.delete_product_image_quietly(previous_public_id)

    return product


@router.post("/{product_id}/restore", response_model=schemas.ProductResponse)
def restore_product(
    workspace_id: int,
    product_id: int,
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    crud.require_workspace_role(
        workspace_id,
        current_user,
        db,
        crud.PRODUCT_WRITE_ROLES,
    )

    return crud.restore_product(
        product_id,
        db,
        workspace_id,
        user_id=current_user.id,
    )


@router.post(
    "/{product_id}/stock",
    response_model=schemas.StockMovementResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_stock_movement(
    workspace_id: int,
    product_id: int,
    movement_data: schemas.StockMovementCreate,
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    crud.require_workspace_role(
        workspace_id,
        current_user,
        db,
        crud.STOCK_WRITE_ROLES,
    )

    return crud.create_stock_movement(
        workspace_id,
        product_id,
        movement_data,
        db,
        user_id=current_user.id,
    )


@router.get(
    "/{product_id}/stock-movements",
    response_model=list[schemas.StockMovementResponse],
)
def list_product_stock_movements(
    workspace_id: int,
    product_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
    page: int = Query(default=1, ge=1),
    limit: int = Query(default=20, ge=1, le=100),
):
    crud.require_workspace_role(
        workspace_id,
        current_user,
        db,
        crud.READ_ROLES,
    )

    return crud.list_product_stock_movements(
        product_id,
        db,
        workspace_id,
        page,
        limit,
    )
