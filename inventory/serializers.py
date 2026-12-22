from datetime import date
from rest_framework import serializers
from .models import (
    Product,
    Batch,
    StockMovement,
    CycleCountSession,
    CycleCountLine,
)


class BatchSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source="product.name", read_only=True)
    status = serializers.SerializerMethodField()
    days_remaining = serializers.SerializerMethodField()
    potential_loss = serializers.SerializerMethodField()

    class Meta:
        model = Batch
        fields = [
            "id",
            "product",
            "product_name",
            "lot_number",
            "quantity",
            "expiry_date",
            "unit_cost",
            "status",
            "days_remaining",
            "potential_loss",
        ]

    def get_days_remaining(self, obj):
        if not obj.expiry_date:
            return None
        return (obj.expiry_date - date.today()).days

    def get_status(self, obj):
        days = self.get_days_remaining(obj)
        if days is None:
            return "OK"
        if days < 0:
            return "EXPIRED"
        if days <= 14:
            return "FLASH_CLEARANCE"
        if days <= 30:
            return "EXPIRING_SOON"
        return "OK"

    def get_potential_loss(self, obj):
        days = self.get_days_remaining(obj)
        if days is not None and days <= 30 and obj.quantity > 0:
            return round(float(obj.quantity * obj.unit_cost), 2)
        return 0.0


class ProductSerializer(serializers.ModelSerializer):
    total_quantity = serializers.SerializerMethodField()
    batches = BatchSerializer(many=True, read_only=True)

    class Meta:
        model = Product
        fields = [
            "id",
            "barcode",
            "name",
            "category",
            "min_stock",
            "unit_price",
            "total_quantity",
            "batches",
        ]

    def get_total_quantity(self, obj):
        return sum(b.quantity for b in obj.batches.all())


class StockMovementSerializer(serializers.ModelSerializer):
    product_name = serializers.SerializerMethodField()
    lot_number = serializers.SerializerMethodField()

    class Meta:
        model = StockMovement
        fields = [
            "id",
            "batch",
            "product_name",
            "lot_number",
            "movement_type",
            "reason",
            "delta",
            "quantity_before",
            "quantity_after",
            "actor",
            "created_at",
        ]

    def get_product_name(self, obj):
        if obj.batch and obj.batch.product:
            return obj.batch.product.name
        return None

    def get_lot_number(self, obj):
        return obj.batch.lot_number if obj.batch else None


class CycleCountLineSerializer(serializers.ModelSerializer):
    product_name = serializers.SerializerMethodField()
    lot_number = serializers.SerializerMethodField()

    class Meta:
        model = CycleCountLine
        fields = [
            "id",
            "batch",
            "product_name",
            "lot_number",
            "theoretical_qty",
            "counted_qty",
            "variance",
        ]

    def get_product_name(self, obj):
        if obj.batch and obj.batch.product:
            return obj.batch.product.name
        return None

    def get_lot_number(self, obj):
        return obj.batch.lot_number if obj.batch else None


class CycleCountSessionSerializer(serializers.ModelSerializer):
    lines = CycleCountLineSerializer(many=True, read_only=True)

    class Meta:
        model = CycleCountSession
        fields = ["id", "created_at", "actor", "notes", "lines"]