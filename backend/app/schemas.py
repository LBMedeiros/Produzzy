import re
from datetime import date, datetime
from enum import Enum
from typing import Any, Optional

from pydantic import BaseModel, Field, ConfigDict, field_validator


# Upper bound for stored quantities. Well below PostgreSQL's 32-bit integer
# limit (2,147,483,647) so accumulation never overflows the column — and a
# billion units is already far beyond any realistic inventory.
MAX_QUANTITY = 1_000_000_000


def validate_password_strength(value):
    """Password policy: at least one number and one special character (the
    8-character minimum is enforced by each field's `min_length`)."""
    if isinstance(value, str):
        if not re.search(r"\d", value):
            raise ValueError("A senha deve conter ao menos um número.")
        if not re.search(r"[^A-Za-z0-9]", value):
            raise ValueError("A senha deve conter ao menos um caractere especial.")

    return value


class StockMovementType(str, Enum):
    entrada = "entrada"
    saida = "saida"
    ajuste = "ajuste"


class WorkspaceRole(str, Enum):
    owner = "owner"
    admin = "admin"
    manager = "manager"
    employee = "employee"
    requester = "requester"
    viewer = "viewer"


class InviteStatus(str, Enum):
    pending = "pending"
    accepted = "accepted"
    expired = "expired"
    revoked = "revoked"


class InviteLinkStatus(str, Enum):
    active = "active"
    expired = "expired"
    revoked = "revoked"


class ProductStatus(str, Enum):
    active = "active"
    deleted = "deleted"
    all = "all"


class CategoryStatus(str, Enum):
    active = "active"
    deleted = "deleted"
    all = "all"


class ReplenishmentType(str, Enum):
    purchase = "purchase"
    production = "production"


class ReplenishmentStatus(str, Enum):
    open = "open"
    in_progress = "in_progress"
    completed = "completed"
    stocked = "stocked"
    canceled = "canceled"


class ReplenishmentStatusFilter(str, Enum):
    open = "open"
    in_progress = "in_progress"
    completed = "completed"
    stocked = "stocked"
    canceled = "canceled"
    all = "all"


def normalize_email_input(value):
    if not isinstance(value, str):
        return value

    return value.strip().lower()


def normalize_required_name(value):
    if not isinstance(value, str):
        return value

    value = value.strip()

    if not value:
        raise ValueError("Name cannot be blank.")

    return value


def normalize_present_required_name(value):
    if value is None:
        raise ValueError("Name cannot be blank.")

    return normalize_required_name(value)


class UserCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    email: str = Field(
        min_length=3,
        max_length=255,
        pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$",
    )
    password: str = Field(min_length=8, max_length=128)

    @field_validator("name", mode="before")
    @classmethod
    def normalize_name(cls, value):
        return normalize_required_name(value)

    @field_validator("email", mode="before")
    @classmethod
    def normalize_email(cls, value):
        return normalize_email_input(value)

    @field_validator("password")
    @classmethod
    def check_password(cls, value):
        return validate_password_strength(value)


class UserLogin(BaseModel):
    email: str = Field(
        min_length=3,
        max_length=255,
        pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$",
    )
    password: str = Field(min_length=1, max_length=128)
    remember_me: bool = False

    @field_validator("email", mode="before")
    @classmethod
    def normalize_email(cls, value):
        return normalize_email_input(value)


class GoogleAuthCode(BaseModel):
    code: str = Field(min_length=1)
    redirect_uri: str = Field(min_length=1, max_length=500)
    remember_me: bool = False


class UserResponse(BaseModel):
    id: int
    name: str
    email: str
    avatar_url: Optional[str] = None
    is_active: bool
    has_password: bool = True
    recovery_email: Optional[str] = None
    recovery_email_verified: bool = False
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None

    model_config = ConfigDict(from_attributes=True)


class UserProfileUpdate(BaseModel):
    name: str = Field(min_length=1, max_length=100)

    @field_validator("name", mode="before")
    @classmethod
    def normalize_name(cls, value):
        return normalize_required_name(value)


class UserEmailChange(BaseModel):
    email: str = Field(
        min_length=3,
        max_length=255,
        pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$",
    )
    current_password: str = Field(min_length=1, max_length=128)

    @field_validator("email", mode="before")
    @classmethod
    def normalize_email(cls, value):
        return normalize_email_input(value)


class UserPasswordChange(BaseModel):
    current_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=8, max_length=128)

    @field_validator("new_password")
    @classmethod
    def check_password(cls, value):
        return validate_password_strength(value)


class PasswordResetRequest(BaseModel):
    email: str = Field(
        min_length=3,
        max_length=255,
        pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$",
    )

    @field_validator("email", mode="before")
    @classmethod
    def normalize_email(cls, value):
        return normalize_email_input(value)


class PasswordResetConfirm(BaseModel):
    token: str = Field(min_length=1, max_length=2000)
    new_password: str = Field(min_length=8, max_length=128)

    @field_validator("new_password")
    @classmethod
    def check_password(cls, value):
        return validate_password_strength(value)


class EmailVerificationRequest(BaseModel):
    email: str = Field(
        min_length=3,
        max_length=255,
        pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$",
    )

    @field_validator("email", mode="before")
    @classmethod
    def normalize_email(cls, value):
        return normalize_email_input(value)


class EmailVerificationConfirm(BaseModel):
    token: str = Field(min_length=1, max_length=2000)


class RecoveryEmailUpdate(BaseModel):
    recovery_email: str = Field(
        min_length=3,
        max_length=255,
        pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$",
    )
    current_password: str = Field(min_length=1, max_length=128)

    @field_validator("recovery_email", mode="before")
    @classmethod
    def normalize_email(cls, value):
        return normalize_email_input(value)


class RecoveryEmailVerificationConfirm(BaseModel):
    token: str = Field(min_length=1, max_length=2000)


class AccountDeletionRequest(BaseModel):
    # Required for password accounts; Google-only accounts (no password) may omit.
    current_password: Optional[str] = Field(default=None, max_length=128)


class MessageResponse(BaseModel):
    message: str


class RecoveryEmailResponse(UserResponse):
    # False when the confirmation e-mail could not be sent (SMTP off or a
    # delivery failure), so the screen can say so instead of claiming success.
    verification_email_sent: bool = False


class RecoveryEmailResendResponse(MessageResponse):
    verification_email_sent: bool = False


class Token(BaseModel):
    access_token: str
    token_type: str
    user: UserResponse


class EmailChangeResponse(Token):
    pass


class TokenData(BaseModel):
    email: Optional[str] = None


class WorkspaceCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)

    @field_validator("name", mode="before")
    @classmethod
    def normalize_name(cls, value):
        return normalize_required_name(value)


class WorkspaceUpdate(BaseModel):
    name: str = Field(min_length=1, max_length=100)

    @field_validator("name", mode="before")
    @classmethod
    def normalize_name(cls, value):
        return normalize_required_name(value)


class WorkspaceResponse(BaseModel):
    id: int
    name: str
    owner_id: int
    current_user_role: Optional[str] = None
    current_user_title: Optional[str] = None
    # Active members (pending invites excluded); filled on the list endpoint.
    member_count: Optional[int] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None

    model_config = ConfigDict(from_attributes=True)


class WorkspaceMemberResponse(BaseModel):
    id: int
    workspace_id: int
    user_id: int
    role: str
    title: Optional[str] = None
    user_name: Optional[str] = None
    user_email: Optional[str] = None
    user_avatar_url: Optional[str] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None

    model_config = ConfigDict(from_attributes=True)


class WorkspaceMemberUpdate(BaseModel):
    role: WorkspaceRole


class WorkspaceMemberTitleUpdate(BaseModel):
    title: Optional[str] = Field(default=None, max_length=50)


class WorkspaceOwnershipTransfer(BaseModel):
    member_id: int
    # The workspace name typed back as confirmation (works for Google-only
    # accounts, which have no password to re-enter).
    confirmation_name: str = Field(min_length=1, max_length=100)
    # Cargo the current owner keeps after handing the workspace over.
    new_title: str = Field(min_length=1, max_length=50)


class WorkspaceInviteCreate(BaseModel):
    # Without an e-mail the invite is an open, single-use link: whoever accepts
    # it first joins with the chosen role.
    email: Optional[str] = Field(
        default=None,
        min_length=3,
        max_length=255,
        pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$",
    )
    # The cargo (`title`) defines the access level. `role` alone is still
    # accepted for invites without a cargo; sent together they must agree.
    role: Optional[WorkspaceRole] = None
    title: Optional[str] = Field(default=None, max_length=50)

    @field_validator("email", mode="before")
    @classmethod
    def normalize_email(cls, value):
        value = normalize_email_input(value)
        return value or None


class WorkspaceInviteLinkCreate(BaseModel):
    role: WorkspaceRole = WorkspaceRole.viewer


class WorkspaceInviteResponse(BaseModel):
    id: int
    workspace_id: int
    email: str
    is_open_invite: bool = False
    role: str
    title: Optional[str] = None
    token: str
    status: str
    invite_url: str
    expires_at: datetime
    created_by_user_id: int
    accepted_by_user_id: Optional[int] = None
    created_at: Optional[datetime] = None
    accepted_at: Optional[datetime] = None

    model_config = ConfigDict(from_attributes=True)


class WorkspaceInviteLinkResponse(BaseModel):
    id: int
    workspace_id: int
    token: str
    role: str
    status: str
    invite_url: str
    expires_at: datetime
    created_by_user_id: int
    created_at: Optional[datetime] = None
    revoked_at: Optional[datetime] = None
    usage_count: int = 0

    model_config = ConfigDict(from_attributes=True)


class WorkspaceInviteLinkListResponse(BaseModel):
    id: int
    workspace_id: int
    role: str
    status: str
    expires_at: datetime
    created_by_user_id: int
    created_at: Optional[datetime] = None
    revoked_at: Optional[datetime] = None
    usage_count: int = 0

    model_config = ConfigDict(from_attributes=True)


class WorkspaceTeamResponse(BaseModel):
    members: list[WorkspaceMemberResponse] = Field(default_factory=list)
    pending_invites: list[WorkspaceInviteResponse] = Field(default_factory=list)


class ProductCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    category: str = Field(min_length=1, max_length=100)
    quantity: int = Field(ge=0, le=MAX_QUANTITY)
    # Both limits are required (minimum >= 1, maximum > minimum). The rule is
    # checked in crud.validate_stock_limits so the error reads in Portuguese.
    minimum_quantity: int = Field(ge=0, le=MAX_QUANTITY)
    maximum_quantity: Optional[int] = Field(default=None, ge=0, le=MAX_QUANTITY)

    @field_validator("name", "category", mode="before")
    @classmethod
    def normalize_required_text(cls, value):
        return normalize_present_required_name(value)


class ProductUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=100)
    category: Optional[str] = Field(default=None, min_length=1, max_length=100)
    quantity: Optional[int] = Field(default=None, ge=0, le=MAX_QUANTITY)
    minimum_quantity: Optional[int] = Field(default=None, ge=0, le=MAX_QUANTITY)
    maximum_quantity: Optional[int] = Field(default=None, ge=0, le=MAX_QUANTITY)

    @field_validator("name", "category", mode="before")
    @classmethod
    def normalize_required_text(cls, value):
        return normalize_present_required_name(value)


class ProductLimitsBulkUpdate(BaseModel):
    """Same minimum and maximum for many products at once: either the chosen
    `product_ids` or every active product of a `category`."""
    product_ids: Optional[list[int]] = Field(default=None, min_length=1, max_length=5000)
    category: Optional[str] = Field(default=None, min_length=1, max_length=100)
    minimum_quantity: int = Field(ge=0, le=MAX_QUANTITY)
    maximum_quantity: int = Field(ge=0, le=MAX_QUANTITY)

    @field_validator("category", mode="before")
    @classmethod
    def strip_category(cls, value):
        return value.strip() if isinstance(value, str) else value


class ProductLimitsBulkResult(BaseModel):
    updated_count: int
    minimum_quantity: int
    maximum_quantity: int


class ProductLastMovement(BaseModel):
    movement_type: str
    quantity: int
    user_name: Optional[str] = None
    user_email: Optional[str] = None
    created_at: Optional[datetime] = None

    model_config = ConfigDict(from_attributes=True)


class ProductImportItemStatus(str, Enum):
    create = "create"
    exists = "exists"
    error = "error"


class ProductImportItem(BaseModel):
    row: int
    name: Optional[str] = None
    category: Optional[str] = None
    quantity: int = 0
    minimum_quantity: int = 0
    maximum_quantity: Optional[int] = None
    image_url: Optional[str] = None
    status: ProductImportItemStatus
    message: Optional[str] = None
    product_id: Optional[int] = None
    # True when the row has an image link and its product still has no photo:
    # the client sends those links to `/{product_id}/image-url` one by one.
    needs_image: bool = False


class ProductImportResult(BaseModel):
    dry_run: bool
    total_rows: int
    create_count: int
    existing_count: int
    error_count: int
    image_count: int
    new_categories: list[str]
    items: list[ProductImportItem]


class ProductImageFromUrl(BaseModel):
    url: str = Field(min_length=1, max_length=500)

    @field_validator("url", mode="before")
    @classmethod
    def validate_url(cls, value):
        if not isinstance(value, str):
            return value

        value = value.strip()

        if not re.match(r"^https?://[^\s/]+", value, re.IGNORECASE):
            raise ValueError("Use um link http:// ou https://.")

        return value


class ProductResponse(BaseModel):
    id: int
    workspace_id: Optional[int] = None
    name: str
    category: str
    category_id: Optional[int] = None
    quantity: int
    minimum_quantity: int
    maximum_quantity: Optional[int] = None
    image_url: Optional[str] = None
    is_active: bool
    deleted_at: Optional[datetime] = None
    deleted_by_user_id: Optional[int] = None
    deleted_by_category_id: Optional[int] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None
    # Filled on list endpoints only (see crud.attach_last_movements).
    last_movement: Optional[ProductLastMovement] = None

    model_config = ConfigDict(from_attributes=True)


class StockMovementCreate(BaseModel):
    movement_type: StockMovementType
    # entrada/saída exigem > 0 (validado em crud.create_stock_movement);
    # ajuste aceita 0 para corrigir o estoque para vazio.
    quantity: int = Field(ge=0, le=MAX_QUANTITY)
    reason: Optional[str] = Field(default=None, max_length=255)
    replenishment_request_id: Optional[int] = Field(default=None, gt=0)


class StockMovementResponse(BaseModel):
    id: int
    workspace_id: Optional[int] = None
    product_id: int
    product_name: Optional[str] = None
    movement_type: str
    quantity: int
    quantity_before: int
    quantity_after: int
    reason: Optional[str] = None
    user_id: Optional[int] = None
    user_name: Optional[str] = None
    user_email: Optional[str] = None
    created_at: Optional[datetime] = None

    model_config = ConfigDict(from_attributes=True)


class ReplenishmentRequestCreate(BaseModel):
    product_id: int
    type: ReplenishmentType
    quantity_needed: int = Field(gt=0, le=MAX_QUANTITY)
    notes: Optional[str] = None
    assigned_to_user_id: Optional[int] = None


class ReplenishmentRequestUpdate(BaseModel):
    type: Optional[ReplenishmentType] = None
    status: Optional[ReplenishmentStatus] = None
    quantity_needed: Optional[int] = Field(default=None, gt=0, le=MAX_QUANTITY)
    notes: Optional[str] = None
    assigned_to_user_id: Optional[int] = None


class ReplenishmentAssigneeResponse(BaseModel):
    id: int = Field(validation_alias="user_id")
    name: str
    email: str
    role: Optional[str] = None

    model_config = ConfigDict(
        from_attributes=True,
        populate_by_name=True,
    )


class ReplenishmentRequestResponse(BaseModel):
    id: int
    workspace_id: int
    product_id: int
    created_by_user_id: int
    assigned_to_user_id: Optional[int] = None
    type: str
    status: str
    quantity_needed: int
    notes: Optional[str] = None
    created_at: datetime
    updated_at: datetime
    completed_at: Optional[datetime] = None
    product_name: Optional[str] = None
    product_category: Optional[str] = None
    current_quantity: Optional[int] = None
    minimum_quantity: Optional[int] = None
    maximum_quantity: Optional[int] = None
    created_by_name: Optional[str] = None
    assigned_to_name: Optional[str] = None
    assignees: list[ReplenishmentAssigneeResponse] = Field(default_factory=list)

    model_config = ConfigDict(from_attributes=True)


class ReplenishmentMessageCreate(BaseModel):
    body: str = Field(min_length=1, max_length=1000)

    @field_validator("body", mode="before")
    @classmethod
    def strip_body(cls, value):
        return value.strip() if isinstance(value, str) else value


class ReplenishmentMessageResponse(BaseModel):
    id: int
    replenishment_id: int
    user_id: int
    user_name: Optional[str] = None
    user_avatar_url: Optional[str] = None
    body: str
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class StockMovementRequestStatus(str, Enum):
    pending = "pending"
    approved = "approved"
    rejected = "rejected"
    canceled = "canceled"


def _strip_text(value):
    return value.strip() if isinstance(value, str) else value


class StockMovementRequestCreate(BaseModel):
    product_id: int = Field(gt=0)
    # Only entrada/saída can be requested; ajuste stays with Operação and up
    # (validated in crud.create_stock_movement_request).
    movement_type: StockMovementType
    quantity: int = Field(gt=0, le=MAX_QUANTITY)
    reason: str = Field(min_length=1, max_length=255)

    @field_validator("reason", mode="before")
    @classmethod
    def strip_reason(cls, value):
        return _strip_text(value)


class StockMovementRequestApprove(BaseModel):
    # Omitted = approve the requested quantity. A different quantity needs a
    # note explaining the change.
    quantity: Optional[int] = Field(default=None, gt=0, le=MAX_QUANTITY)
    note: Optional[str] = Field(default=None, max_length=255)

    @field_validator("note", mode="before")
    @classmethod
    def strip_note(cls, value):
        value = _strip_text(value)
        return value or None


class StockMovementRequestReject(BaseModel):
    note: str = Field(min_length=1, max_length=255)

    @field_validator("note", mode="before")
    @classmethod
    def strip_note(cls, value):
        return _strip_text(value)


class StockMovementRequestResponse(BaseModel):
    id: int
    workspace_id: int
    product_id: int
    product_name: Optional[str] = None
    product_quantity: Optional[int] = None
    movement_type: str
    status: str
    requested_quantity: int
    approved_quantity: Optional[int] = None
    reason: str
    review_note: Optional[str] = None
    requested_by_user_id: int
    requested_by_name: Optional[str] = None
    reviewed_by_user_id: Optional[int] = None
    reviewed_by_name: Optional[str] = None
    stock_movement_id: Optional[int] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None
    reviewed_at: Optional[datetime] = None

    model_config = ConfigDict(from_attributes=True)


class StockMovementRequestMessageCreate(BaseModel):
    body: str = Field(min_length=1, max_length=1000)

    @field_validator("body", mode="before")
    @classmethod
    def strip_body(cls, value):
        return _strip_text(value)


class StockMovementRequestMessageResponse(BaseModel):
    id: int
    request_id: int
    user_id: int
    user_name: Optional[str] = None
    user_avatar_url: Optional[str] = None
    body: str
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class CategoryCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    description: Optional[str] = Field(default=None, max_length=255)

    @field_validator("name", mode="before")
    @classmethod
    def normalize_name(cls, value):
        return normalize_present_required_name(value)


class CategoryUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=100)
    description: Optional[str] = Field(default=None, max_length=255)

    @field_validator("name", mode="before")
    @classmethod
    def normalize_name(cls, value):
        return normalize_present_required_name(value)


class CategoryResponse(BaseModel):
    id: int
    workspace_id: Optional[int] = None
    name: str
    description: Optional[str] = None
    is_active: bool
    deleted_at: Optional[datetime] = None
    deleted_by_user_id: Optional[int] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None

    model_config = ConfigDict(from_attributes=True)


class CategoryRestoreResponse(BaseModel):
    category: CategoryResponse
    restored_products_count: int
    skipped_products_count: int


class DashboardSummary(BaseModel):
    total_products: int
    total_categories: int
    low_stock_products: int
    out_of_stock_products: int = 0
    total_stock_quantity: int
    total_stock_movements: int
    # Context for the summary tiles (docs/redesign Fase 2).
    low_stock_in_replenishment: int = 0
    out_of_stock_without_replenishment: int = 0
    movements_today: int = 0
    movements_yesterday: int = 0


class WorkspaceSearchProductResult(BaseModel):
    id: int
    name: str
    category: str
    code: str
    quantity: int
    minimum_quantity: int
    maximum_quantity: Optional[int] = None


class WorkspaceSearchReplenishmentResult(BaseModel):
    id: int
    product_id: int
    product_name: str
    product_category: Optional[str] = None
    product_code: str
    status: str
    quantity_needed: int


class WorkspaceSearchResponse(BaseModel):
    products: list[WorkspaceSearchProductResult] = Field(default_factory=list)
    replenishments: list[WorkspaceSearchReplenishmentResult] = Field(
        default_factory=list
    )


class AuditLogResponse(BaseModel):
    id: int
    workspace_id: Optional[int] = None
    user_id: Optional[int] = None
    action: str
    entity_type: str
    entity_id: Optional[int] = None
    metadata: Optional[dict[str, Any]] = Field(
        default=None,
        validation_alias="metadata_json",
    )
    created_at: Optional[datetime] = None

    model_config = ConfigDict(
        from_attributes=True,
        populate_by_name=True,
    )


class DashboardAttentionProduct(ProductResponse):
    # Active (open / in progress / ready) replenishment for the product, so the
    # dashboard can offer "Repor" or point to the request already open.
    active_replenishment_id: Optional[int] = None
    active_replenishment_status: Optional[str] = None


class DashboardActivityResponse(AuditLogResponse):
    # Resolved names for a readable sentence ("Ana deu entrada de +20 em X").
    user_name: Optional[str] = None
    user_avatar_url: Optional[str] = None
    product_name: Optional[str] = None


class DashboardMovementDay(BaseModel):
    # Movements per local day: entries raised stock, exits lowered it.
    date: date
    entries: int = 0
    exits: int = 0
    total: int = 0


class DashboardResponse(BaseModel):
    summary: DashboardSummary
    attention_products: list[DashboardAttentionProduct] = Field(default_factory=list)
    recent_activity: list[DashboardActivityResponse] = Field(default_factory=list)
    movements_by_day: list[DashboardMovementDay] = Field(default_factory=list)
    stalled_replenishments: list[ReplenishmentRequestResponse] = Field(
        default_factory=list
    )
    ready_replenishments: list[ReplenishmentRequestResponse] = Field(
        default_factory=list
    )
