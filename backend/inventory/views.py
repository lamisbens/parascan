from datetime import date, timedelta
from django.db import transaction
from django.db.models import Sum
from django.utils import timezone
from rest_framework import status, viewsets
from rest_framework.decorators import action, api_view
from rest_framework.response import Response
from .models import (
    Product,
    Batch,
    StockMovement,
    CycleCountSession,
    CycleCountLine,
)
from .serializers import (
    ProductSerializer,
    BatchSerializer,
    StockMovementSerializer,
    CycleCountSessionSerializer,
)


class ProductViewSet(viewsets.ModelViewSet):
    queryset = Product.objects.prefetch_related("batches").all()
    serializer_class = ProductSerializer


class BatchViewSet(viewsets.ModelViewSet):
    queryset = Batch.objects.select_related("product").order_by("expiry_date")
    serializer_class = BatchSerializer

    def perform_create(self, serializer):
        actor = self.request.headers.get("X-Actor", "staff")
        with transaction.atomic():
            batch = serializer.save()
            StockMovement.objects.create(
                batch=batch,
                movement_type="ENTREE",
                reason="RECEPTION",
                delta=batch.quantity,
                quantity_before=0,
                quantity_after=batch.quantity,
                actor=actor,
            )

    @action(detail=True, methods=["post"], url_path="stock-out")
    def stock_out(self, request, pk=None):
        actor = request.headers.get("X-Actor", request.data.get("actor", "staff"))
        try:
            qty = int(request.data.get("quantity", 0))
        except (TypeError, ValueError):
            return Response({"detail": "Invalid quantity."}, status=status.HTTP_400_BAD_REQUEST)

        reason = request.data.get("reason", "VENTE")
        valid_reasons = {c[0] for c in StockMovement.REASON_CHOICES}
        if reason not in valid_reasons:
            reason = "VENTE"
        if qty <= 0:
            return Response({"detail": "Quantity must be > 0."}, status=status.HTTP_400_BAD_REQUEST)

        with transaction.atomic():
            batch = self.get_object()
            if qty > batch.quantity:
                return Response(
                    {"detail": f"Insufficient stock ({batch.quantity} available)."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            before = batch.quantity
            batch.quantity = before - qty
            batch.save(update_fields=["quantity"])
            StockMovement.objects.create(
                batch=batch,
                movement_type="SORTIE",
                reason=reason,
                delta=-qty,
                quantity_before=before,
                quantity_after=batch.quantity,
                actor=actor,
            )
        return Response(self.get_serializer(batch).data, status=status.HTTP_200_OK)

    @action(detail=False, methods=["post"], url_path="fefo-stock-out")
    def fefo_stock_out(self, request):
        actor = request.headers.get("X-Actor", request.data.get("actor", "staff"))
        product_id = request.data.get("product_id")
        reason = request.data.get("reason", "VENTE")
        try:
            qty = int(request.data.get("quantity", 1))
        except (TypeError, ValueError):
            return Response({"detail": "Invalid quantity."}, status=status.HTTP_400_BAD_REQUEST)

        today = date.today()
        with transaction.atomic():
            batches = list(
                Batch.objects.select_for_update()
                .filter(product_id=product_id, quantity__gt=0, expiry_date__gte=today)
                .order_by("expiry_date", "id")
            )
            total_available = sum(b.quantity for b in batches)
            if qty <= 0 or qty > total_available:
                return Response(
                    {"detail": f"Insufficient valid stock ({total_available} available)."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            remaining = qty
            touched = []
            for b in batches:
                if remaining == 0:
                    break
                take = min(b.quantity, remaining)
                before = b.quantity
                b.quantity = before - take
                b.save(update_fields=["quantity"])
                StockMovement.objects.create(
                    batch=b,
                    movement_type="SORTIE",
                    reason=reason,
                    delta=-take,
                    quantity_before=before,
                    quantity_after=b.quantity,
                    actor=actor,
                )
                remaining -= take
                touched.append(b.id)
        return Response({"deducted": qty, "batches": touched}, status=status.HTTP_200_OK)


class StockMovementViewSet(viewsets.ReadOnlyModelViewSet):
    serializer_class = StockMovementSerializer

    def get_queryset(self):
        qs = StockMovement.objects.select_related("batch__product").order_by("-created_at")
        m_type = self.request.query_params.get("movement_type")
        actor = self.request.query_params.get("actor")
        if m_type:
            qs = qs.filter(movement_type=m_type)
        if actor:
            qs = qs.filter(actor=actor)
        return qs[:250]


@api_view(["GET"])
def alerts(request):
    days = int(request.query_params.get("days", 30))
    cutoff = date.today() + timedelta(days=days)
    expiring_batches = Batch.objects.select_related("product").filter(expiry_date__lte=cutoff)
    low_stock_products = []
    for p in Product.objects.prefetch_related("batches").all():
        total_qty = p.batches.aggregate(total=Sum("quantity"))["total"] or 0
        if total_qty <= p.min_stock:
            low_stock_products.append(
                {"id": p.id, "name": p.name, "total_qty": total_qty, "min_stock": p.min_stock}
            )
    return Response(
        {
            "expiring_or_expired": BatchSerializer(expiring_batches, many=True).data,
            "low_stock": low_stock_products,
        }
    )


@api_view(["GET"])
def insights_dashboard(request):
    today = date.today()
    now = timezone.now()
    batches = list(Batch.objects.select_related("product").all())
    products = list(Product.objects.prefetch_related("batches").all())

    total_units = sum(b.quantity for b in batches)
    expired_units = sum(b.quantity for b in batches if b.expiry_date < today)
    flash_units = sum(b.quantity for b in batches if 0 <= (b.expiry_date - today).days <= 14)
    potential_loss = sum(
        float(b.quantity * b.unit_cost)
        for b in batches
        if (b.expiry_date - today).days <= 30 and b.quantity > 0
    )

    low_stock_count = 0
    dead_stock_count = 0
    seasonal_spikes = []

    recent_cutoff = now - timedelta(days=14)
    prev_cutoff = now - timedelta(days=28)

    for p in products:
        total_q = sum(b.quantity for b in p.batches.all())
        if total_q <= p.min_stock:
            low_stock_count += 1

        last_move = (
            StockMovement.objects.filter(batch__product=p)
            .order_by("-created_at")
            .values_list("created_at", flat=True)
            .first()
        )
        if total_q > 0 and (last_move is None or (now - last_move).days >= 45):
            dead_stock_count += 1

        recent_out = abs(
            StockMovement.objects.filter(
                batch__product=p, movement_type="SORTIE", created_at__gte=recent_cutoff
            ).aggregate(t=Sum("delta"))["t"]
            or 0
        )
        prev_out = abs(
            StockMovement.objects.filter(
                batch__product=p,
                movement_type="SORTIE",
                created_at__gte=prev_cutoff,
                created_at__lt=recent_cutoff,
            ).aggregate(t=Sum("delta"))["t"]
            or 0
        )
        if recent_out >= max(5, prev_out * 1.8):
            seasonal_spikes.append(
                {
                    "product_id": p.id,
                    "name": p.name,
                    "recent_14d": recent_out,
                    "prev_14d": prev_out,
                }
            )

    penalty = (
        (expired_units / max(total_units, 1)) * 45
        + (flash_units / max(total_units, 1)) * 20
        + (low_stock_count / max(len(products), 1)) * 20
        + (dead_stock_count / max(len(products), 1)) * 15
    )
    health_score = max(0, min(100, round(100 - penalty)))

    return Response(
        {
            "health_score": health_score,
            "potential_loss_total": round(potential_loss, 2),
            "flash_clearance_units": flash_units,
            "dead_stock_products": dead_stock_count,
            "seasonal_spikes": seasonal_spikes,
        }
    )


@api_view(["GET", "POST"])
def cycle_count(request):
    if request.method == "GET":
        sample = list(
            Batch.objects.select_related("product")
            .filter(quantity__gt=0)
            .order_by("expiry_date")[:10]
        )
        return Response({"targets": BatchSerializer(sample, many=True).data})

    actor = request.headers.get("X-Actor", request.data.get("actor", "staff"))
    lines_data = request.data.get("lines", [])
    with transaction.atomic():
        session = CycleCountSession.objects.create(actor=actor, notes="Blind cycle count")
        for line in lines_data:
            batch = Batch.objects.select_for_update().get(id=line["batch_id"])
            counted = int(line["counted_qty"])
            before = batch.quantity
            variance = counted - before
            CycleCountLine.objects.create(
                session=session,
                batch=batch,
                theoretical_qty=before,
                counted_qty=counted,
                variance=variance,
            )
            if variance != 0:
                batch.quantity = max(0, counted)
                batch.save(update_fields=["quantity"])
                StockMovement.objects.create(
                    batch=batch,
                    movement_type="AJUSTEMENT",
                    reason="CYCLE_COUNT",
                    delta=variance,
                    quantity_before=before,
                    quantity_after=batch.quantity,
                    actor=actor,
                )
    return Response(CycleCountSessionSerializer(session).data, status=status.HTTP_201_CREATED)


@api_view(["GET"])
def click_and_collect_feed(request):
    today = date.today()
    items = []
    for p in Product.objects.prefetch_related("batches").all():
        valid_qty = sum(
            b.quantity for b in p.batches.all() if b.quantity > 0 and b.expiry_date >= today
        )
        if valid_qty > 0:
            items.append(
                {
                    "id": p.id,
                    "barcode": p.barcode,
                    "name": p.name,
                    "category": p.category,
                    "unit_price": float(p.unit_price),
                    "available_qty": valid_qty,
                }
            )
    return Response({"available_products": items})