from django.db import models


class Product(models.Model):
    barcode = models.CharField(max_length=64, unique=True)
    name = models.CharField(max_length=200)
    category = models.CharField(max_length=100, default="Parapharmacie")
    min_stock = models.IntegerField(default=5)
    unit_price = models.DecimalField(max_digits=10, decimal_places=2, default=0)

    def __str__(self):
        return f"{self.name} ({self.barcode})"


class Batch(models.Model):
    product = models.ForeignKey(Product, on_delete=models.CASCADE, related_name="batches")
    lot_number = models.CharField(max_length=80)
    quantity = models.IntegerField(default=0)
    expiry_date = models.DateField()
    unit_cost = models.DecimalField(max_digits=10, decimal_places=2, default=0)

    def __str__(self):
        return f"{self.product.name} - {self.lot_number}"


class StockMovement(models.Model):
    MOVEMENT_TYPES = [
        ("ENTREE", "Entrée"),
        ("SORTIE", "Sortie"),
        ("AJUSTEMENT", "Ajustement"),
    ]
    REASON_CHOICES = [
        ("VENTE", "Vente"),
        ("CASSE", "Casse"),
        ("PERIME", "Périmé"),
        ("RECEPTION", "Réception"),
        ("CYCLE_COUNT", "Inventaire tournant"),
    ]

    batch = models.ForeignKey(Batch, on_delete=models.CASCADE, related_name="movements")
    movement_type = models.CharField(max_length=16, choices=MOVEMENT_TYPES)
    reason = models.CharField(max_length=16, choices=REASON_CHOICES, default="VENTE")
    delta = models.IntegerField()
    quantity_before = models.IntegerField()
    quantity_after = models.IntegerField()
    actor = models.CharField(max_length=80, default="staff")
    created_at = models.DateTimeField(auto_now_add=True)


class CycleCountSession(models.Model):
    created_at = models.DateTimeField(auto_now_add=True)
    actor = models.CharField(max_length=80, default="staff")
    notes = models.CharField(max_length=255, blank=True, default="")


class CycleCountLine(models.Model):
    session = models.ForeignKey(CycleCountSession, on_delete=models.CASCADE, related_name="lines")
    batch = models.ForeignKey(Batch, on_delete=models.CASCADE)
    theoretical_qty = models.IntegerField()
    counted_qty = models.IntegerField()
    variance = models.IntegerField()