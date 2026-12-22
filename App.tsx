import React, { useEffect, useState, useCallback, useMemo } from "react";
import {
  SafeAreaView,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  FlatList,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
  RefreshControl,
  Alert,
  Modal,
  Vibration,
  Share,
} from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Notifications from "expo-notifications";
import { StatusBar } from "expo-status-bar";
import {
  CameraView,
  useCameraPermissions,
  BarcodeScanningResult,
} from "expo-camera";
import { api } from "./src/api/client";
import { Product, AlertsResponse, BatchStatus } from "./src/types";
import { parseGS1Barcode } from "./src/utils/gs1";
import { ExecutiveTabs } from "./src/components/ExecutiveTabs";
import { ExecutiveTab } from "./src/types/executive";

type Tab =
  | "alerts"
  | "add"
  | "catalog"
  | "history"
  | "radar"
  | "cycle"
  | "collect";
type ExitReason = "VENTE" | "CASSE" | "PERIME";

const OFFLINE_QUEUE_KEY = "@parascan_pending_batches_v1";

interface BatchItem {
  id: number;
  product: number;
  product_name?: string;
  lot_number: string;
  quantity: number;
  expiry_date: string;
  status: BatchStatus;
}

interface MovementItem {
  id: number;
  batch: number;
  product_name: string;
  lot_number: string;
  movement_type: "ENTREE" | "SORTIE" | "AJUSTEMENT";
  reason: string;
  delta: number;
  quantity_before: number;
  quantity_after: number;
  created_at: string;
}

interface ForecastItem {
  product_id: number;
  name: string;
  total_qty: number;
  min_stock: number;
  daily_rate: number;
  days_left: number | null;
  dead_stock: boolean;
  suggested_order: number;
  expiring_before_stockout: boolean;
}

interface PendingBatchPayload {
  id: string;
  productId?: number;
  productPayload?: {
    barcode: string;
    name: string;
    category: string;
    min_stock: number;
  };
  batchPayload: {
    product?: number;
    lot_number: string;
    quantity: number;
    expiry_date: string;
  };
}

function getDaysRemaining(expiryDate: string): number | null {
  const target = new Date(`${expiryDate}T00:00:00`);
  if (Number.isNaN(target.getTime())) return null;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.ceil(
    (target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24)
  );
}

function formatExpiryLabel(expiryDate: string, status: BatchStatus): string {
  const days = getDaysRemaining(expiryDate);
  if (days === null) return expiryDate;
  if (days < 0 || status === "EXPIRED") return `${expiryDate} (Expiré J${days})`;
  return `${expiryDate} (J-${days})`;
}

export default function App() {
  const [tab, setTab] = useState<Tab>("alerts");
  const [alerts, setAlerts] = useState<AlertsResponse>({
    expiring_or_expired: [],
    low_stock: [],
  });
  const [products, setProducts] = useState<Product[]>([]);
  const [batches, setBatches] = useState<BatchItem[]>([]);
  const [movements, setMovements] = useState<MovementItem[]>([]);
  const [forecastItems, setForecastItems] = useState<ForecastItem[]>([]);
  const [movementFilter, setMovementFilter] = useState<
    "ALL" | "ENTREE" | "SORTIE"
  >("ALL");

  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [lastSync, setLastSync] = useState<string>("");

  const [pendingQueue, setPendingQueue] = useState<PendingBatchPayload[]>([]);
  const [syncingQueue, setSyncingQueue] = useState(false);

  const [searchQuery, setSearchQuery] = useState("");
  const [onlyLowStock, setOnlyLowStock] = useState(false);
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);

  const [stockOutBatch, setStockOutBatch] = useState<BatchItem | null>(null);
  const [stockOutQty, setStockOutQty] = useState("1");
  const [stockOutReason, setStockOutReason] = useState<ExitReason>("VENTE");

  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanLocked, setScanLocked] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [continuousMode, setContinuousMode] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();

  const [barcode, setBarcode] = useState("");
  const [productName, setProductName] = useState("");
  const [category, setCategory] = useState("Parapharmacie");
  const [minStock, setMinStock] = useState("5");
  const [lotNumber, setLotNumber] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [expiryDate, setExpiryDate] = useState("2027-12-31");
  const [matchedProduct, setMatchedProduct] = useState<Product | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const persistQueue = useCallback(async (queue: PendingBatchPayload[]) => {
    setPendingQueue(queue);
    try {
      await AsyncStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(queue));
    } catch {}
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(OFFLINE_QUEUE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) setPendingQueue(parsed);
        }
      } catch {}
    })();
  }, []);

  const triggerCriticalNotification = useCallback(
    async (criticalCount: number) => {
      if (criticalCount <= 0) return;
      try {
        const perm = await Notifications.getPermissionsAsync();
        if (!perm.granted) {
          const req = await Notifications.requestPermissionsAsync();
          if (!req.granted) return;
        }
        await Notifications.scheduleNotificationAsync({
          content: {
            title: "ParaScan — Alerte Stock",
            body: `${criticalCount} lot(s) expiré(s) ou proche(s) de la péremption.`,
          },
          trigger: null,
        });
      } catch {}
    },
    []
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [alertsRes, productsRes, batchesRes, movRes, forecastRes] =
        await Promise.all([
          api.get<AlertsResponse>("/alerts/"),
          api.get<Product[]>("/products/"),
          api
            .get<BatchItem[]>("/batches/")
            .catch(() => ({ data: [] as BatchItem[] })),
          api
            .get<MovementItem[]>("/movements/")
            .catch(() => ({ data: [] as MovementItem[] })),
          api
            .get<{ items: ForecastItem[] }>("/forecast/")
            .catch(() => ({ data: { items: [] } })),
        ]);
      setAlerts(alertsRes.data);
      setProducts(productsRes.data);
      setBatches(Array.isArray(batchesRes.data) ? batchesRes.data : []);
      setMovements(Array.isArray(movRes.data) ? movRes.data : []);
      setForecastItems(forecastRes.data?.items || []);
      setLastSync(new Date().toLocaleTimeString());

      const expiredCount = (alertsRes.data?.expiring_or_expired || []).filter(
        (b) => b.status === "EXPIRED"
      ).length;
      if (expiredCount > 0) {
        triggerCriticalNotification(expiredCount);
      }
    } catch (err: any) {
      const target = (err?.config?.baseURL || "") + (err?.config?.url || "");
      Alert.alert(
        "Erreur réseau",
        `${err?.message || "Impossible de joindre Django."}\n${target}`
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [triggerCriticalNotification]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const applyBarcodeMatch = useCallback(
    (code: string) => {
      const clean = code.trim();
      setBarcode(clean);
      const found = products.find((p) => p.barcode.trim() === clean) || null;
      setMatchedProduct(found);
      if (found) {
        setProductName(found.name);
        setCategory(found.category || "Parapharmacie");
        setMinStock(String(found.min_stock ?? 5));
      }
    },
    [products]
  );

  const openScanner = async () => {
    setScanLocked(false);
    setTorchOn(false);
    if (!permission?.granted) {
      const res = await requestPermission();
      if (!res.granted) {
        Alert.alert("Permission refusée", "Autorisez l'accès à la caméra.");
        return;
      }
    }
    setScannerOpen(true);
  };

  const handleBarcodeScanned = (result: BarcodeScanningResult) => {
    if (scanLocked) return;
    const raw = (result?.data || "").trim();
    if (!raw) return;

    setScanLocked(true);
    Vibration.vibrate(60);

    const parsed = parseGS1Barcode(raw);
    const finalCode = parsed.barcode || raw;
    applyBarcodeMatch(finalCode);
    if (parsed.lotNumber) setLotNumber(parsed.lotNumber);
    if (parsed.expiryDate) setExpiryDate(parsed.expiryDate);

    if (!continuousMode) {
      setTorchOn(false);
      setScannerOpen(false);
      setTimeout(() => setScanLocked(false), 800);
    } else {
      Alert.alert("Code scanné", finalCode);
      setTimeout(() => setScanLocked(false), 1500);
    }
  };

  const submitPayloadToApi = async (item: PendingBatchPayload) => {
    let productId = item.productId;
    if (!productId && item.productPayload) {
      const prodRes = await api.post<Product>("/products/", item.productPayload);
      productId = prodRes.data.id;
    }
    await api.post("/batches/", {
      ...item.batchPayload,
      product: productId,
    });
  };

  const syncPendingQueue = async () => {
    if (pendingQueue.length === 0 || syncingQueue) return;
    setSyncingQueue(true);
    const remaining: PendingBatchPayload[] = [];
    for (const item of pendingQueue) {
      try {
        await submitPayloadToApi(item);
      } catch {
        remaining.push(item);
      }
    }
    await persistQueue(remaining);
    setSyncingQueue(false);
    await loadData();
    Alert.alert(
      "Synchronisation",
      remaining.length === 0
        ? "Tous les lots en attente ont été envoyés."
        : `${remaining.length} lot(s) encore en attente.`
    );
  };

  const handleAddBatch = async () => {
    if (!barcode.trim() || !lotNumber.trim() || !expiryDate.trim()) {
      Alert.alert(
        "Champs requis",
        "Code-barres, lot et date d'expiration requis."
      );
      return;
    }

    const payload: PendingBatchPayload = {
      id: `${Date.now()}`,
      productId: matchedProduct?.id,
      productPayload: matchedProduct?.id
        ? undefined
        : {
            barcode: barcode.trim(),
            name: productName.trim() || `Produit ${barcode.trim()}`,
            category: category.trim() || "Parapharmacie",
            min_stock: Number(minStock) || 0,
          },
      batchPayload: {
        product: matchedProduct?.id,
        lot_number: lotNumber.trim(),
        quantity: Number(quantity) || 1,
        expiry_date: expiryDate.trim(),
      },
    };

    setSubmitting(true);
    try {
      await submitPayloadToApi(payload);
      Alert.alert("Succès", "Lot enregistré (ENTREE tracée).");
      setLotNumber("");
      setQuantity("1");
      await loadData();
      setTab("alerts");
    } catch (err: any) {
      if (!err?.response) {
        await persistQueue([...pendingQueue, payload]);
        Alert.alert("Hors ligne", "Lot sauvegardé localement.");
      } else {
        Alert.alert(
          "Erreur",
          `HTTP ${err.response.status}: ${JSON.stringify(err.response.data)}`
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  const executeStockOut = async (
    batch: BatchItem,
    delta: number,
    reason: ExitReason
  ) => {
    if (delta <= 0 || delta > batch.quantity) {
      Alert.alert("Quantité invalide", `Disponible : ${batch.quantity}`);
      return;
    }
    try {
      await api.post(`/batches/${batch.id}/stock-out/`, {
        quantity: delta,
        reason,
      });
      Vibration.vibrate(40);
      setStockOutBatch(null);
      await loadData();
    } catch (err: any) {
      Alert.alert(
        "Erreur sortie",
        err?.response?.data ? JSON.stringify(err.response.data) : err?.message
      );
    }
  };

  const executeFefoStockOut = async (productId: number, qty: number) => {
    try {
      await api.post("/batches/fefo-stock-out/", {
        product_id: productId,
        quantity: qty,
        reason: "VENTE",
      });
      Vibration.vibrate(50);
      Alert.alert(
        "FEFO",
        `Sortie de -${qty} appliquée sur le lot le plus proche.`
      );
      await loadData();
    } catch (err: any) {
      Alert.alert(
        "FEFO impossible",
        err?.response?.data?.detail || "Stock insuffisant."
      );
    }
  };

  const exportCommandeCsv = async () => {
    const orderLines = forecastItems.filter((f) => f.suggested_order > 0);
    const rows = [
      "produit,stock_actuel,min_stock,jours_restants,commande_suggeree,dead_stock",
      ...orderLines.map(
        (f) =>
          `"${f.name}",${f.total_qty},${f.min_stock},${f.days_left ?? ""},${f.suggested_order},${f.dead_stock}`
      ),
    ];
    await Share.share({
      title: "Bon de Commande ParaScan",
      message: rows.join("\n"),
    });
  };

  const kpis = useMemo(() => {
    const totalUnits = products.reduce(
      (acc, p) => acc + (p.total_quantity || 0),
      0
    );
    const criticalAlerts = alerts.expiring_or_expired.length;
    const lowStockCount = alerts.low_stock.length;
    return { totalUnits, criticalAlerts, lowStockCount };
  }, [products, alerts]);

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return products.filter((p) => {
      const matchesQuery =
        !q ||
        p.name.toLowerCase().includes(q) ||
        p.barcode.toLowerCase().includes(q) ||
        (p.category || "").toLowerCase().includes(q);
      const matchesLow = !onlyLowStock || p.total_quantity <= p.min_stock;
      return matchesQuery && matchesLow;
    });
  }, [products, searchQuery, onlyLowStock]);

  const selectedProductBatches = useMemo(() => {
    if (!selectedProduct) return [];
    return batches.filter((b) => b.product === selectedProduct.id);
  }, [batches, selectedProduct]);

  const filteredMovements = useMemo(() => {
    if (movementFilter === "ALL") return movements;
    return movements.filter((m) => m.movement_type === movementFilter);
  }, [movements, movementFilter]);

  const statusColor = (status: BatchStatus) => {
    if (status === "EXPIRED") return "#dc2626";
    if (status === "EXPIRING_SOON") return "#d97706";
    return "#16a34a";
  };

  return (
    <SafeAreaView style={styles.safe}>
      <StatusBar style="dark" />
      <View style={styles.header}>
        <View style={styles.rowBetween}>
          <View>
            <Text style={styles.title}>ParaScan Pro</Text>
            <Text style={styles.subtitle}>
              FEFO • Prévisions • Traçabilité{lastSync ? ` • ${lastSync}` : ""}
            </Text>
          </View>
          <TouchableOpacity style={styles.exportBtn} onPress={exportCommandeCsv}>
            <Text style={styles.scanBtnText}>Commande CSV</Text>
          </TouchableOpacity>
        </View>
        <View style={styles.kpiRow}>
          <View style={styles.kpiBox}>
            <Text style={styles.kpiVal}>{kpis.totalUnits}</Text>
            <Text style={styles.kpiLbl}>Unités</Text>
          </View>
          <View style={styles.kpiBox}>
            <Text style={styles.kpiVal}>{kpis.criticalAlerts}</Text>
            <Text style={styles.kpiLbl}>Péremption</Text>
          </View>
          <View style={styles.kpiBox}>
            <Text style={styles.kpiVal}>{kpis.lowStockCount}</Text>
            <Text style={styles.kpiLbl}>Stock bas</Text>
          </View>
        </View>
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.tabs}
        contentContainerStyle={styles.tabsContent}
      >
        {(
          [
            ["alerts", "Alertes"],
            ["add", "+ Lot"],
            ["catalog", "Catalogue"],
            ["history", "Historique"],
            ["radar", "Radar"],
            ["cycle", "Inventaire"],
            ["collect", "Click & Collect"],
          ] as [Tab, string][]
        ).map(([key, label]) => (
          <TouchableOpacity
            key={key}
            style={[styles.tabBtn, tab === key && styles.tabActive]}
            onPress={() => setTab(key)}
          >
            <Text style={[styles.tabText, tab === key && styles.tabTextActive]}>
              {label}
            </Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      {pendingQueue.length > 0 && (
        <View style={styles.queueBanner}>
          <Text style={styles.queueText}>
            {pendingQueue.length} lot(s) en attente (local)
          </Text>
          <TouchableOpacity
            style={styles.queueBtn}
            onPress={syncPendingQueue}
            disabled={syncingQueue}
          >
            <Text style={styles.scanBtnText}>
              {syncingQueue ? "Synchro..." : "Synchroniser"}
            </Text>
          </TouchableOpacity>
        </View>
      )}

      {loading && !refreshing ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color="#0f766e" />
        </View>
      ) : tab === "alerts" ? (
        <ScrollView
          contentContainerStyle={styles.content}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                loadData();
              }}
            />
          }
        >
          <Text style={styles.sectionTitle}>
            Péremption / Expirés ({alerts.expiring_or_expired.length})
          </Text>
          {alerts.expiring_or_expired.map((b) => (
            <View
              key={b.id}
              style={[
                styles.card,
                { borderLeftWidth: 4, borderLeftColor: statusColor(b.status) },
              ]}
            >
              <View style={styles.rowBetween}>
                <Text style={styles.cardTitle}>{b.product_name}</Text>
                <Text style={[styles.badge, { color: statusColor(b.status) }]}>
                  {b.status}
                </Text>
              </View>
              <Text style={styles.meta}>
                Lot: {b.lot_number} • Qté: {b.quantity} •{" "}
                {formatExpiryLabel(b.expiry_date, b.status)}
              </Text>
            </View>
          ))}

          <Text style={styles.sectionTitle}>
            Prévisions & Smart Commande ({forecastItems.length})
          </Text>
          {forecastItems.map((f) => (
            <View key={f.product_id} style={styles.card}>
              <View style={styles.rowBetween}>
                <Text style={styles.cardTitle}>{f.name}</Text>
                <Text style={styles.qtyPill}>
                  {f.days_left !== null
                    ? `Rupture ~${f.days_left}j`
                    : "Faible rotation"}
                </Text>
              </View>
              <Text style={styles.meta}>
                Stock: {f.total_qty} (Min {f.min_stock}) • Vitesse: {f.daily_rate}
                /j
                {f.suggested_order > 0
                  ? ` • Commander: +${f.suggested_order}`
                  : ""}
                {f.dead_stock ? " • DEAD STOCK" : ""}
                {f.expiring_before_stockout ? " • RISQUE PÉREMPTION" : ""}
              </Text>
            </View>
          ))}
        </ScrollView>
      ) : tab === "add" ? (
        <ScrollView contentContainerStyle={styles.content}>
          <Text style={styles.label}>Code-barres / GS1</Text>
          <View style={styles.barcodeRow}>
            <TextInput
              style={[styles.input, { flex: 1 }]}
              value={barcode}
              onChangeText={applyBarcodeMatch}
              placeholder="ex: 3400930001122"
              keyboardType="numeric"
            />
            <TouchableOpacity style={styles.scanBtn} onPress={openScanner}>
              <Text style={styles.scanBtnText}>Scan</Text>
            </TouchableOpacity>
          </View>
          {matchedProduct ? (
            <Text style={styles.matchHint}>
              Produit reconnu : {matchedProduct.name} (Stock:{" "}
              {matchedProduct.total_quantity})
            </Text>
          ) : null}

          <Text style={styles.label}>Nom du produit (si nouveau)</Text>
          <TextInput
            style={styles.input}
            value={productName}
            onChangeText={setProductName}
          />

          <Text style={styles.label}>Catégorie</Text>
          <TextInput
            style={styles.input}
            value={category}
            onChangeText={setCategory}
          />

          <Text style={styles.label}>Stock minimum</Text>
          <TextInput
            style={styles.input}
            value={minStock}
            onChangeText={setMinStock}
            keyboardType="numeric"
          />

          <Text style={styles.label}>Numéro de lot</Text>
          <TextInput
            style={styles.input}
            value={lotNumber}
            onChangeText={setLotNumber}
          />

          <Text style={styles.label}>Quantité</Text>
          <TextInput
            style={styles.input}
            value={quantity}
            onChangeText={setQuantity}
            keyboardType="numeric"
          />

          <Text style={styles.label}>Date d'expiration (YYYY-MM-DD)</Text>
          <TextInput
            style={styles.input}
            value={expiryDate}
            onChangeText={setExpiryDate}
          />

          <TouchableOpacity
            style={[styles.submitBtn, submitting && { opacity: 0.6 }]}
            onPress={handleAddBatch}
            disabled={submitting}
          >
            <Text style={styles.submitText}>
              {submitting ? "Enregistrement..." : "Enregistrer le lot"}
            </Text>
          </TouchableOpacity>
        </ScrollView>
      ) : tab === "catalog" ? (
        <View style={{ flex: 1 }}>
          <View style={styles.filterBar}>
            <TextInput
              style={[styles.input, { flex: 1 }]}
              value={searchQuery}
              onChangeText={setSearchQuery}
              placeholder="Rechercher nom, code ou catégorie..."
            />
            <TouchableOpacity
              style={[
                styles.filterChip,
                onlyLowStock && styles.filterChipActive,
              ]}
              onPress={() => setOnlyLowStock((v) => !v)}
            >
              <Text
                style={[
                  styles.filterChipText,
                  onlyLowStock && { color: "#fff" },
                ]}
              >
                Stock bas
              </Text>
            </TouchableOpacity>
          </View>

          <FlatList
            data={filteredProducts}
            keyExtractor={(item) => String(item.id)}
            contentContainerStyle={styles.content}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={() => {
                  setRefreshing(true);
                  loadData();
                }}
              />
            }
            renderItem={({ item }) => (
              <TouchableOpacity
                style={styles.card}
                onPress={() => setSelectedProduct(item)}
              >
                <View style={styles.rowBetween}>
                  <Text style={styles.cardTitle}>{item.name}</Text>
                  <Text style={styles.qtyPill}>
                    Total: {item.total_quantity}
                  </Text>
                </View>
                <Text style={styles.meta}>
                  Code: {item.barcode} • {item.category} • Min: {item.min_stock}
                </Text>
              </TouchableOpacity>
            )}
          />
        </View>
      ) : tab === "history" ? (
        <View style={{ flex: 1 }}>
          <View style={styles.filterBar}>
            {(["ALL", "ENTREE", "SORTIE"] as const).map((m) => (
              <TouchableOpacity
                key={m}
                style={[
                  styles.reasonChip,
                  movementFilter === m && styles.filterChipActive,
                ]}
                onPress={() => setMovementFilter(m)}
              >
                <Text
                  style={[
                    styles.filterChipText,
                    movementFilter === m && { color: "#fff" },
                  ]}
                >
                  {m}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
          <FlatList
            data={filteredMovements}
            keyExtractor={(m) => String(m.id)}
            contentContainerStyle={styles.content}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={() => {
                  setRefreshing(true);
                  loadData();
                }}
              />
            }
            renderItem={({ item }) => (
              <View style={styles.card}>
                <View style={styles.rowBetween}>
                  <Text style={styles.cardTitle}>{item.product_name}</Text>
                  <Text
                    style={[
                      styles.badge,
                      {
                        color:
                          item.movement_type === "ENTREE"
                            ? "#16a34a"
                            : "#dc2626",
                      },
                    ]}
                  >
                    {item.movement_type} (
                    {item.delta > 0 ? `+${item.delta}` : item.delta})
                  </Text>
                </View>
                <Text style={styles.meta}>
                  Lot: {item.lot_number} • {item.reason} •{" "}
                  {item.quantity_before} → {item.quantity_after}
                </Text>
              </View>
            )}
          />
        </View>
      ) : (
        <ExecutiveTabs
          activeTab={tab as ExecutiveTab}
          onAfterSync={loadData}
        />
      )}

      <Modal
        visible={!!selectedProduct}
        animationType="slide"
        onRequestClose={() => setSelectedProduct(null)}
      >
        <SafeAreaView style={styles.safe}>
          <View style={styles.header}>
            <Text style={styles.title}>{selectedProduct?.name}</Text>
            <Text style={styles.subtitle}>
              Code: {selectedProduct?.barcode} • Total:{" "}
              {selectedProduct?.total_quantity}
            </Text>
          </View>
          <ScrollView contentContainerStyle={styles.content}>
            {selectedProduct && (
              <TouchableOpacity
                style={styles.submitBtn}
                onPress={() => executeFefoStockOut(selectedProduct.id, 1)}
              >
                <Text style={styles.submitText}>
                  Sortie FEFO -1 (Lot le plus proche)
                </Text>
              </TouchableOpacity>
            )}
            <Text style={styles.sectionTitle}>Lots du produit</Text>
            {selectedProductBatches.map((b) => (
              <View key={b.id} style={styles.card}>
                <View style={styles.rowBetween}>
                  <Text style={styles.cardTitle}>Lot: {b.lot_number}</Text>
                  <Text style={[styles.badge, { color: statusColor(b.status) }]}>
                    {b.status}
                  </Text>
                </View>
                <Text style={styles.meta}>
                  Qté: {b.quantity} •{" "}
                  {formatExpiryLabel(b.expiry_date, b.status)}
                </Text>
                <View style={styles.stockOutRow}>
                  <TouchableOpacity
                    style={styles.outBtn}
                    onPress={() => executeStockOut(b, 1, "VENTE")}
                  >
                    <Text style={styles.scanBtnText}>-1</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.outBtn}
                    onPress={() => executeStockOut(b, 5, "VENTE")}
                  >
                    <Text style={styles.scanBtnText}>-5</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.outBtn, { backgroundColor: "#0f766e" }]}
                    onPress={() => {
                      setStockOutQty("1");
                      setStockOutReason("VENTE");
                      setStockOutBatch(b);
                    }}
                  >
                    <Text style={styles.scanBtnText}>Sortie -X</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ))}
            <TouchableOpacity
              style={styles.closeCamBtn}
              onPress={() => setSelectedProduct(null)}
            >
              <Text style={styles.scanBtnText}>Fermer</Text>
            </TouchableOpacity>
          </ScrollView>
        </SafeAreaView>
      </Modal>

      <Modal
        visible={!!stockOutBatch}
        transparent
        animationType="fade"
        onRequestClose={() => setStockOutBatch(null)}
      >
        <View style={styles.backdrop}>
          <View style={styles.dialog}>
            <Text style={styles.cardTitle}>
              Sortie de stock • Lot {stockOutBatch?.lot_number}
            </Text>
            <TextInput
              style={[styles.input, { marginTop: 10 }]}
              value={stockOutQty}
              onChangeText={setStockOutQty}
              keyboardType="numeric"
            />
            <View style={styles.stockOutRow}>
              {(["VENTE", "CASSE", "PERIME"] as ExitReason[]).map((reason) => (
                <TouchableOpacity
                  key={reason}
                  style={[
                    styles.reasonChip,
                    stockOutReason === reason && styles.filterChipActive,
                  ]}
                  onPress={() => setStockOutReason(reason)}
                >
                  <Text
                    style={[
                      styles.filterChipText,
                      stockOutReason === reason && { color: "#fff" },
                    ]}
                  >
                    {reason}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
            <View style={styles.stockOutRow}>
              <TouchableOpacity
                style={[styles.submitBtn, { flex: 1, marginTop: 6 }]}
                onPress={() =>
                  stockOutBatch &&
                  executeStockOut(
                    stockOutBatch,
                    Number(stockOutQty) || 0,
                    stockOutReason
                  )
                }
              >
                <Text style={styles.submitText}>Valider</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.closeCamBtn, { flex: 1, marginTop: 6 }]}
                onPress={() => setStockOutBatch(null)}
              >
                <Text style={styles.scanBtnText}>Annuler</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      <Modal
        visible={scannerOpen}
        animationType="slide"
        onRequestClose={() => {
          setTorchOn(false);
          setScannerOpen(false);
        }}
      >
        <View style={styles.cameraWrap}>
          <CameraView
            style={styles.camera}
            facing="back"
            enableTorch={torchOn}
            barcodeScannerSettings={{
              barcodeTypes: [
                "ean13",
                "ean8",
                "code128",
                "code39",
                "upc_a",
                "upc_e",
                "datamatrix",
                "qr",
              ],
            }}
            onBarcodeScanned={scanLocked ? undefined : handleBarcodeScanned}
          />
          <View style={styles.cameraOverlay}>
            <Text style={styles.cameraHint}>
              Placez le code-barres / GS1 dans le cadre
            </Text>
            <View style={styles.cameraActions}>
              <TouchableOpacity
                style={[styles.torchBtn, torchOn && styles.torchBtnActive]}
                onPress={() => setTorchOn((v) => !v)}
              >
                <Text style={styles.scanBtnText}>
                  {torchOn ? "Flash ON" : "Flash OFF"}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.torchBtn,
                  continuousMode && styles.torchBtnActive,
                ]}
                onPress={() => setContinuousMode((v) => !v)}
              >
                <Text style={styles.scanBtnText}>
                  {continuousMode ? "Continu ON" : "Continu OFF"}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.closeCamBtn}
                onPress={() => {
                  setTorchOn(false);
                  setScannerOpen(false);
                }}
              >
                <Text style={styles.scanBtnText}>Fermer</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "#f8fafc" },
  center: { flex: 1, justifyContent: "center", alignItems: "center" },
  header: {
    backgroundColor: "#ffffff",
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#e2e8f0",
  },
  title: { fontSize: 20, fontWeight: "800", color: "#0f172a" },
  subtitle: { fontSize: 12, color: "#64748b", marginTop: 2 },
  exportBtn: {
    backgroundColor: "#0f766e",
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 8,
  },
  kpiRow: { flexDirection: "row", gap: 8, marginTop: 10 },
  kpiBox: {
    flex: 1,
    backgroundColor: "#f0fdfa",
    borderRadius: 10,
    paddingVertical: 8,
    alignItems: "center",
    borderWidth: 1,
    borderColor: "#ccfbf1",
  },
  kpiVal: { fontSize: 17, fontWeight: "800", color: "#0f766e" },
  kpiLbl: { fontSize: 11, color: "#475569", marginTop: 1 },
  tabs: {
    maxHeight: 48,
    backgroundColor: "#ffffff",
    borderBottomWidth: 1,
    borderBottomColor: "#e2e8f0",
  },
  tabsContent: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 8,
  },
  tabBtn: {
    paddingVertical: 12,
    paddingHorizontal: 14,
    alignItems: "center",
    borderBottomWidth: 2,
    borderBottomColor: "transparent",
  },
  tabActive: { borderBottomColor: "#0f766e" },
  tabText: { fontSize: 13, fontWeight: "600", color: "#64748b" },
  tabTextActive: { color: "#0f766e", fontWeight: "700" },
  queueBanner: {
    backgroundColor: "#fef3c7",
    paddingHorizontal: 14,
    paddingVertical: 8,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  queueText: { color: "#92400e", fontSize: 13, fontWeight: "600" },
  queueBtn: {
    backgroundColor: "#d97706",
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
  },
  content: { padding: 14, paddingBottom: 36 },
  sectionTitle: {
    fontSize: 15,
    fontWeight: "700",
    color: "#0f172a",
    marginTop: 8,
    marginBottom: 8,
  },
  card: {
    backgroundColor: "#ffffff",
    borderRadius: 10,
    padding: 12,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: "#e2e8f0",
  },
  cardTitle: { fontSize: 14, fontWeight: "700", color: "#0f172a", flex: 1 },
  meta: { fontSize: 12, color: "#475569", marginTop: 4 },
  badge: { fontSize: 12, fontWeight: "700" },
  qtyPill: {
    fontSize: 12,
    fontWeight: "700",
    color: "#0f766e",
    backgroundColor: "#f0fdfa",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  rowBetween: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 8,
  },
  label: {
    fontSize: 13,
    fontWeight: "600",
    color: "#334155",
    marginTop: 10,
    marginBottom: 4,
  },
  input: {
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: "#cbd5e1",
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: "#0f172a",
  },
  barcodeRow: { flexDirection: "row", gap: 8, alignItems: "center" },
  scanBtn: {
    backgroundColor: "#0f766e",
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 8,
  },
  scanBtnText: { color: "#ffffff", fontWeight: "700", fontSize: 13 },
  matchHint: { color: "#0f766e", fontSize: 12, marginTop: 4, fontWeight: "600" },
  submitBtn: {
    backgroundColor: "#0f766e",
    borderRadius: 10,
    paddingVertical: 13,
    alignItems: "center",
    marginTop: 16,
  },
  submitText: { color: "#ffffff", fontWeight: "700", fontSize: 15 },
  filterBar: {
    flexDirection: "row",
    gap: 8,
    padding: 12,
    backgroundColor: "#ffffff",
    borderBottomWidth: 1,
    borderBottomColor: "#e2e8f0",
    alignItems: "center",
  },
  filterChip: {
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 8,
    backgroundColor: "#e2e8f0",
  },
  reasonChip: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: 8,
    backgroundColor: "#e2e8f0",
    alignItems: "center",
  },
  filterChipActive: { backgroundColor: "#0f766e" },
  filterChipText: { fontSize: 12, fontWeight: "700", color: "#334155" },
  stockOutRow: { flexDirection: "row", gap: 8, marginTop: 10 },
  outBtn: {
    flex: 1,
    backgroundColor: "#334155",
    paddingVertical: 8,
    borderRadius: 8,
    alignItems: "center",
  },
  closeCamBtn: {
    backgroundColor: "#475569",
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 8,
    alignItems: "center",
    marginTop: 14,
  },
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.5)",
    justifyContent: "center",
    padding: 20,
  },
  dialog: {
    backgroundColor: "#ffffff",
    borderRadius: 12,
    padding: 16,
  },
  cameraWrap: { flex: 1, backgroundColor: "#000000" },
  camera: { flex: 1 },
  cameraOverlay: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    padding: 18,
    backgroundColor: "rgba(0,0,0,0.65)",
  },
  cameraHint: {
    color: "#ffffff",
    textAlign: "center",
    fontSize: 14,
    fontWeight: "600",
    marginBottom: 12,
  },
  cameraActions: { flexDirection: "row", gap: 8 },
  torchBtn: {
    flex: 1,
    backgroundColor: "#334155",
    paddingVertical: 11,
    borderRadius: 8,
    alignItems: "center",
    marginTop: 14,
  },
  torchBtnActive: { backgroundColor: "#d97706" },
});