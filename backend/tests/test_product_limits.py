"""Stock limits: required minimum and maximum, products from before limits
("limites pendentes") and the bulk update by products or category."""
import pytest

from app import models
from app.database import SessionLocal


def create_product(client, headers, workspace_id, name, category="Geral", minimum=2, maximum=20):
    response = client.post(
        f"/workspaces/{workspace_id}/products",
        json={
            "name": name,
            "category": category,
            "quantity": 5,
            "minimum_quantity": minimum,
            "maximum_quantity": maximum,
        },
        headers=headers,
    )
    assert response.status_code == 201, response.text
    return response.json()


def make_legacy(product_id):
    """A product created before limits existed: minimum 0 and no maximum."""
    with SessionLocal() as db:
        product = db.get(models.Product, product_id)
        product.minimum_quantity = 0
        product.maximum_quantity = None
        db.commit()


def get_product(client, headers, workspace_id, product_id):
    response = client.get(f"/workspaces/{workspace_id}/products/{product_id}", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


def set_limits(client, headers, workspace_id, **payload):
    return client.post(f"/workspaces/{workspace_id}/products/limits", json=payload, headers=headers)


def test_create_returns_both_limits(client, user_factory, workspace_factory):
    owner = user_factory()
    workspace = workspace_factory(owner["headers"])

    product = create_product(client, owner["headers"], workspace["id"], "Lenço", minimum=50, maximum=200)

    assert product["minimum_quantity"] == 50
    assert product["maximum_quantity"] == 200


@pytest.mark.parametrize(
    ("minimum", "maximum", "detail"),
    [
        (2, None, "Defina o estoque máximo."),
        (0, 10, "O estoque mínimo deve ser pelo menos 1."),
        (10, 10, "O estoque máximo deve ser maior que o estoque mínimo."),
        (10, 3, "O estoque máximo deve ser maior que o estoque mínimo."),
    ],
)
def test_create_requires_a_valid_range(
    client, user_factory, workspace_factory, minimum, maximum, detail
):
    owner = user_factory()
    workspace = workspace_factory(owner["headers"])
    payload = {"name": "Boné", "category": "Geral", "quantity": 1, "minimum_quantity": minimum}

    if maximum is not None:
        payload["maximum_quantity"] = maximum

    response = client.post(
        f"/workspaces/{workspace['id']}/products", json=payload, headers=owner["headers"]
    )

    assert response.status_code == 400
    assert response.json()["detail"] == detail


def test_update_keeps_the_range_valid(client, user_factory, workspace_factory):
    owner = user_factory()
    workspace = workspace_factory(owner["headers"])
    product = create_product(client, owner["headers"], workspace["id"], "Cinto", minimum=2, maximum=20)
    url = f"/workspaces/{workspace['id']}/products/{product['id']}"

    # Raising only the minimum past the current maximum is refused (400, not
    # the database constraint's 500).
    too_high = client.patch(url, json={"minimum_quantity": 30}, headers=owner["headers"])
    assert too_high.status_code == 400
    assert too_high.json()["detail"] == "O estoque máximo deve ser maior que o estoque mínimo."

    cleared = client.patch(url, json={"maximum_quantity": None}, headers=owner["headers"])
    assert cleared.status_code == 400
    assert cleared.json()["detail"] == "Defina o estoque máximo."

    ok = client.patch(
        url, json={"minimum_quantity": 30, "maximum_quantity": 90}, headers=owner["headers"]
    )
    assert ok.status_code == 200, ok.text
    assert (ok.json()["minimum_quantity"], ok.json()["maximum_quantity"]) == (30, 90)


def test_pending_product_must_get_both_limits(client, user_factory, workspace_factory):
    owner = user_factory()
    workspace = workspace_factory(owner["headers"])
    product = create_product(client, owner["headers"], workspace["id"], "Antigo")
    make_legacy(product["id"])
    url = f"/workspaces/{workspace['id']}/products/{product['id']}"

    assert get_product(client, owner["headers"], workspace["id"], product["id"])["maximum_quantity"] is None

    # Changes that don't touch the limits still work (e.g. a category rename
    # updating linked products), so pending products are never stuck.
    renamed = client.patch(url, json={"category": "Uniforme"}, headers=owner["headers"])
    assert renamed.status_code == 200, renamed.text

    only_minimum = client.patch(url, json={"minimum_quantity": 5}, headers=owner["headers"])
    assert only_minimum.status_code == 400
    assert only_minimum.json()["detail"] == "Defina o estoque máximo."

    both = client.patch(
        url, json={"minimum_quantity": 5, "maximum_quantity": 15}, headers=owner["headers"]
    )
    assert both.status_code == 200, both.text
    assert both.json()["maximum_quantity"] == 15


def test_bulk_limits_by_products(client, user_factory, workspace_factory):
    owner = user_factory()
    workspace = workspace_factory(owner["headers"])
    first = create_product(client, owner["headers"], workspace["id"], "Aranhas")
    second = create_product(client, owner["headers"], workspace["id"], "Aves")
    untouched = create_product(client, owner["headers"], workspace["id"], "Flores")
    make_legacy(second["id"])

    response = set_limits(
        client,
        owner["headers"],
        workspace["id"],
        product_ids=[first["id"], second["id"], first["id"]],
        minimum_quantity=50,
        maximum_quantity=120,
    )

    assert response.status_code == 200, response.text
    assert response.json() == {"updated_count": 2, "minimum_quantity": 50, "maximum_quantity": 120}

    for product in (first, second):
        current = get_product(client, owner["headers"], workspace["id"], product["id"])
        assert (current["minimum_quantity"], current["maximum_quantity"]) == (50, 120)

    other = get_product(client, owner["headers"], workspace["id"], untouched["id"])
    assert (other["minimum_quantity"], other["maximum_quantity"]) == (2, 20)

    logs = client.get(
        f"/workspaces/{workspace['id']}/audit-logs?limit=100", headers=owner["headers"]
    ).json()
    bulk_updates = [
        log for log in logs
        if log["action"] == "product.updated" and log["metadata"].get("source") == "bulk_limits"
    ]
    assert len(bulk_updates) == 2
    summary = next(log for log in logs if log["action"] == "product.limits_updated")
    assert summary["metadata"]["count"] == 2


def test_bulk_limits_by_category(client, user_factory, workspace_factory):
    owner = user_factory()
    workspace = workspace_factory(owner["headers"])
    nature = create_product(
        client, owner["headers"], workspace["id"], "Aranhas", category="Estudos da Natureza"
    )
    deleted = create_product(
        client, owner["headers"], workspace["id"], "Aves", category="Estudos da Natureza"
    )
    other = create_product(client, owner["headers"], workspace["id"], "Origami", category="Artes")
    client.delete(f"/workspaces/{workspace['id']}/products/{deleted['id']}", headers=owner["headers"])

    response = set_limits(
        client,
        owner["headers"],
        workspace["id"],
        category=" estudos da natureza ",
        minimum_quantity=10,
        maximum_quantity=40,
    )

    assert response.status_code == 200, response.text
    # The product in the trash is not counted or changed.
    assert response.json()["updated_count"] == 1
    assert get_product(client, owner["headers"], workspace["id"], nature["id"])["maximum_quantity"] == 40
    assert get_product(client, owner["headers"], workspace["id"], other["id"])["maximum_quantity"] == 20


@pytest.mark.parametrize(
    ("payload", "status", "detail"),
    [
        ({"minimum_quantity": 5, "maximum_quantity": 10}, 400, "Escolha os produtos ou uma categoria."),
        (
            {"product_ids": [1], "category": "Geral", "minimum_quantity": 5, "maximum_quantity": 10},
            400,
            "Escolha os produtos ou uma categoria.",
        ),
        (
            {"category": "Geral", "minimum_quantity": 0, "maximum_quantity": 10},
            400,
            "O estoque mínimo deve ser pelo menos 1.",
        ),
        (
            {"category": "Geral", "minimum_quantity": 10, "maximum_quantity": 10},
            400,
            "O estoque máximo deve ser maior que o estoque mínimo.",
        ),
        (
            {"category": "Não existe", "minimum_quantity": 1, "maximum_quantity": 10},
            404,
            "Nenhum produto ativo nessa categoria.",
        ),
    ],
)
def test_bulk_limits_invalid_requests(
    client, user_factory, workspace_factory, payload, status, detail
):
    owner = user_factory()
    workspace = workspace_factory(owner["headers"])
    create_product(client, owner["headers"], workspace["id"], "Item")

    response = set_limits(client, owner["headers"], workspace["id"], **payload)

    assert response.status_code == status
    assert response.json()["detail"] == detail


def test_bulk_limits_refuse_products_of_another_workspace(
    client, user_factory, workspace_factory
):
    owner = user_factory()
    workspace = workspace_factory(owner["headers"])
    mine = create_product(client, owner["headers"], workspace["id"], "Meu")
    other_owner = user_factory()
    other_workspace = workspace_factory(other_owner["headers"], name="Outro")
    theirs = create_product(client, other_owner["headers"], other_workspace["id"], "Deles")

    response = set_limits(
        client,
        owner["headers"],
        workspace["id"],
        product_ids=[mine["id"], theirs["id"]],
        minimum_quantity=7,
        maximum_quantity=70,
    )

    assert response.status_code == 404
    # Nothing changes when any id is refused.
    assert get_product(client, owner["headers"], workspace["id"], mine["id"])["maximum_quantity"] == 20
    assert get_product(
        client, other_owner["headers"], other_workspace["id"], theirs["id"]
    )["maximum_quantity"] == 20


@pytest.mark.parametrize("role", ["employee", "requester", "viewer"])
def test_bulk_limits_need_product_write_role(
    client, user_factory, workspace_factory, workspace_member_factory, role
):
    owner = user_factory()
    workspace = workspace_factory(owner["headers"])
    product = create_product(client, owner["headers"], workspace["id"], "Item")
    member = workspace_member_factory(owner["headers"], workspace["id"], role)

    response = set_limits(
        client,
        member["headers"],
        workspace["id"],
        product_ids=[product["id"]],
        minimum_quantity=3,
        maximum_quantity=30,
    )

    assert response.status_code == 403


def test_manager_can_set_bulk_limits(
    client, user_factory, workspace_factory, workspace_member_factory
):
    owner = user_factory()
    workspace = workspace_factory(owner["headers"])
    product = create_product(client, owner["headers"], workspace["id"], "Item")
    manager = workspace_member_factory(owner["headers"], workspace["id"], "manager")

    response = set_limits(
        client,
        manager["headers"],
        workspace["id"],
        product_ids=[product["id"]],
        minimum_quantity=3,
        maximum_quantity=30,
    )

    assert response.status_code == 200, response.text


def test_search_and_replenishment_include_the_maximum(client, user_factory, workspace_factory):
    owner = user_factory()
    workspace = workspace_factory(owner["headers"])
    product = create_product(client, owner["headers"], workspace["id"], "Lenço azul", maximum=60)

    search = client.get(
        f"/workspaces/{workspace['id']}/search?q=Lenço", headers=owner["headers"]
    )
    assert search.status_code == 200, search.text
    assert search.json()["products"][0]["maximum_quantity"] == 60

    replenishment = client.post(
        f"/workspaces/{workspace['id']}/replenishments",
        json={"product_id": product["id"], "type": "purchase", "quantity_needed": 55},
        headers=owner["headers"],
    )
    assert replenishment.status_code == 201, replenishment.text
    assert replenishment.json()["maximum_quantity"] == 60
