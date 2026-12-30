"""Add the maximum stock level to products.

Revision ID: 0023_product_max_quantity
Revises: 0022_stock_movement_requests
Create Date: 2026-12-30

Products now have a required stock range (minimum >= 1, maximum > minimum),
enforced by the API on create and on any limits change. Existing products get
NULL here and show as "limites pendentes" until someone sets both values, so
the column stays nullable; the check only guards rows that have a maximum.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "0023_product_max_quantity"
down_revision: Union[str, None] = "0022_stock_movement_requests"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("products", sa.Column("maximum_quantity", sa.Integer(), nullable=True))
    op.create_check_constraint(
        "ck_products_max_above_min",
        "products",
        "maximum_quantity IS NULL OR maximum_quantity > minimum_quantity",
    )


def downgrade() -> None:
    op.drop_constraint("ck_products_max_above_min", "products", type_="check")
    op.drop_column("products", "maximum_quantity")
