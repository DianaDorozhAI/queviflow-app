"""Reconcile a full Robokassa refund confirmed in the merchant cabinet."""

import argparse
import os
from datetime import UTC, datetime
from decimal import Decimal
from pathlib import Path
from uuid import UUID

import httpx

from app.billing import _database


REFUND_STATUS_URL = "https://services.robokassa.ru/RefundService/Refund/GetState"


def record_full_refund(
    database: Path, merchant: str, invoice: int, refund_reference: UUID, client: httpx.Client,
) -> None:
    """Use the refund request ID from the same invoice in the merchant cabinet."""
    order = _database(
        database,
        """SELECT o.id, o.amount, i.refund_reference FROM robokassa_invoices i
           JOIN plus_orders o ON o.id = i.order_id
           WHERE i.invoice = ? AND o.shop_id = ? AND o.test = 0 AND o.paid_at IS NOT NULL""",
        invoice, f"robokassa:{merchant}",
    )
    if order is None:
        raise ValueError("A paid live Robokassa order was not found")
    response = client.get(REFUND_STATUS_URL, params={"id": str(refund_reference)})
    refund = response.raise_for_status().json(parse_float=Decimal)
    if (refund["label"] != "finished" or UUID(refund["requestId"]) != refund_reference
            or Decimal(refund["amount"]) != Decimal(order["amount"])):
        raise ValueError("The provider has not confirmed a full refund")
    updated = _database(
        database,
        """UPDATE robokassa_invoices
           SET refunded_at = COALESCE(refunded_at, ?), refund_reference = ?
           WHERE order_id = ? AND (refund_reference IS NULL OR refund_reference = ?)
           RETURNING invoice""",
        datetime.now(UTC).isoformat(), str(refund_reference), order["id"], str(refund_reference),
    )
    if not updated:
        raise ValueError("The invoice already has a different refund reference")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("invoice", type=int, help="Invoice number from the merchant cabinet")
    parser.add_argument("refund_reference", type=UUID, help="Refund request ID for that invoice")
    args = parser.parse_args()
    if os.getenv("QUEVIFLOW_BILLING_PROVIDER") != "robokassa" or os.getenv("QUEVIFLOW_BILLING_MODE") != "live":
        parser.error("Use the live Robokassa billing configuration")
    with httpx.Client(timeout=12, trust_env=False) as client:
        record_full_refund(
            Path(os.environ["QUEVIFLOW_BILLING_DATABASE"]), os.environ["QUEVIFLOW_ROBOKASSA_MERCHANT"],
            args.invoice, args.refund_reference, client,
        )
    print("Full refund recorded")


if __name__ == "__main__":
    main()
