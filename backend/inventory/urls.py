from django.urls import include, path
from rest_framework.routers import DefaultRouter
from .views import (
    ProductViewSet,
    BatchViewSet,
    StockMovementViewSet,
    alerts,
    insights_dashboard,
    cycle_count,
    click_and_collect_feed,
)

router = DefaultRouter()
router.register(r"products", ProductViewSet)
router.register(r"batches", BatchViewSet)
router.register(r"movements", StockMovementViewSet, basename="movement")

urlpatterns = [
    path("", include(router.urls)),
    path("alerts/", alerts, name="alerts"),
    path("insights/", insights_dashboard, name="insights"),
    path("forecast/", insights_dashboard, name="forecast"),
    path("cycle-count/", cycle_count, name="cycle-count"),
    path("click-collect/", click_and_collect_feed, name="click-collect"),
]