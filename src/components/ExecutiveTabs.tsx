import React, { useState, useCallback, useEffect } from "react";
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  FlatList,
  StyleSheet,
  ActivityIndicator,
  RefreshControl,
  Alert,
  Vibration,
} from "react-native";
import { api } from "../api/client";
import {
  ExecutiveTab,
  RadarResponse,
  ClickCollectItem,
} from "../types/executive";

interface Props {
  activeTab: ExecutiveTab;
  onAfterSync?: () => Promise<void> | void;
}

export const ExecutiveTabs: React.FC<Props> = ({ activeTab, onAfterSync }) => {
  const [actor, setActor] = useState("Lamis");
  const [radarData, setRadarData] = useState<RadarResponse | null>(null);
  const [clickCollectItems, setClickCollectItems] = useState<
    ClickCollectItem[]
  >([]);

  const [cycleBatchId, setCycleBatchId] = useState("");
  const [countedQty, setCountedQty] = useState("");
  const [cycleNote, setCycleNote] = useState("");

  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const loadExecutiveData = useCallback(async () => {
    setLoading(true);
    try {
      const [insightsRes, collectRes] = await Promise.all([
        api.get<RadarResponse>("/insights/").catch(() => ({ data: null })),
        api.get<any>("/click-collect/").catch(() => ({ data: [] })),
      ]);

      setRadarData(insightsRes.data || null);

      const rawCollect = collectRes.data;
      const list: ClickCollectItem[] = Array.isArray(rawCollect)
        ? rawCollect
        : rawCollect?.items || rawCollect?.results || rawCollect?.orders || [];
      setClickCollectItems(list);
    } catch (err: any) {
      Alert.alert(
        "Erreur Radar / Collect",
        err?.message || "Impossible de charger les données."
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadExecutiveData();
  }, [loadExecutiveData]);

  const submitCycleCount = async () => {
    const batchIdNum = Number(cycleBatchId);
    const qtyNum = Number(countedQty);
    if (!batchIdNum || Number.isNaN(qtyNum) || qtyNum < 0) {
      Alert.alert(
        "Champs invalides",
        "Entrez un ID de lot valide et une quantité >= 0."
      );
      return;
    }

    setSubmitting(true);
    try {
      const cleanActor = actor.trim() || "App";
      await api.post(
        "/cycle-count/",
        {
          batch_id: batchIdNum,
          counted_qty: qtyNum,
          note: cycleNote.trim() || undefined,
          actor: cleanActor,
        },
        {
          headers: {
            "X-Actor": cleanActor,
          },
        }
      );
      Vibration.vibrate(50);
      setCycleBatchId("");
      setCountedQty("");
      setCycleNote("");
      await loadExecutiveData();
      if (onAfterSync) await onAfterSync();
      Alert.alert("Inventaire", "Comptage enregistré avec succès.");
    } catch (err: any) {
      Alert.alert(
        "Erreur inventaire",
        err?.response?.data
          ? JSON.stringify(err.response.data)
          : err?.message || "Échec de l'envoi."
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (loading && !refreshing && !radarData && clickCollectItems.length === 0) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color="#0f766e" />
      </View>
    );
  }

  if (activeTab === "radar") {
    return (
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              loadExecutiveData();
            }}
          />
        }
      >
        <View style={styles.kpiRow}>
          <View style={styles.kpiBox}>
            <Text style={styles.kpiVal}>{radarData?.health_score ?? "—"}</Text>
            <Text style={styles.kpiLbl}>Health Score</Text>
          </View>
          <View style={styles.kpiBox}>
            <Text style={styles.kpiVal}>{radarData?.risk_loss ?? "—"}</Text>
            <Text style={styles.kpiLbl}>Perte Risque</Text>
          </View>
          <View style={styles.kpiBox}>
            <Text style={styles.kpiVal}>{radarData?.flash_j14 ?? "—"}</Text>
            <Text style={styles.kpiLbl}>Flash J-14</Text>
          </View>
        </View>

        <Text style={styles.sectionTitle}>Dead Stock</Text>
        {(radarData?.dead_stock || []).length === 0 ? (
          <Text style={styles.emptyText}>Aucun dead stock signalé.</Text>
        ) : (
          (radarData?.dead_stock || []).map((item, idx) => (
            <View
              key={`${item.product_id ?? item.name}-${idx}`}
              style={styles.card}
            >
              <Text style={styles.cardTitle}>{item.name}</Text>
              <Text style={styles.meta}>Stock actuel: {item.total_qty ?? 0}</Text>
            </View>
          ))
        )}

        <Text style={styles.sectionTitle}>Saisonnalité / Tendances</Text>
        {(radarData?.seasonality || []).length === 0 ? (
          <Text style={styles.emptyText}>Aucune donnée saisonnière.</Text>
        ) : (
          (radarData?.seasonality || []).map((s, idx) => (
            <View key={`${s.label}-${idx}`} style={styles.card}>
              <View style={styles.rowBetween}>
                <Text style={styles.cardTitle}>{s.label}</Text>
                <Text style={styles.badge}>{s.score ?? ""}</Text>
              </View>
              {s.note ? <Text style={styles.meta}>{s.note}</Text> : null}
            </View>
          ))
        )}
      </ScrollView>
    );
  }

  if (activeTab === "cycle") {
    return (
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.sectionTitle}>Inventaire tournant (Cycle Count)</Text>

        <Text style={styles.label}>Opérateur (X-Actor)</Text>
        <TextInput
          style={styles.input}
          value={actor}
          onChangeText={setActor}
          placeholder="ex: Lamis"
        />

        <Text style={styles.label}>ID du lot (Batch ID)</Text>
        <TextInput
          style={styles.input}
          value={cycleBatchId}
          onChangeText={setCycleBatchId}
          keyboardType="numeric"
          placeholder="ex: 12"
        />

        <Text style={styles.label}>Quantité comptée</Text>
        <TextInput
          style={styles.input}
          value={countedQty}
          onChangeText={setCountedQty}
          keyboardType="numeric"
          placeholder="ex: 24"
        />

        <Text style={styles.label}>Remarque (optionnel)</Text>
        <TextInput
          style={styles.input}
          value={cycleNote}
          onChangeText={setCycleNote}
          placeholder="ex: Rayon 2, contrôle matin"
        />

        <TouchableOpacity
          style={[styles.submitBtn, submitting && { opacity: 0.6 }]}
          onPress={submitCycleCount}
          disabled={submitting}
        >
          <Text style={styles.submitText}>
            {submitting ? "Envoi en cours..." : "Valider le comptage"}
          </Text>
        </TouchableOpacity>
      </ScrollView>
    );
  }

  return (
    <FlatList
      data={clickCollectItems}
      keyExtractor={(item, idx) => String(item.id ?? idx)}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => {
            setRefreshing(true);
            loadExecutiveData();
          }}
        />
      }
      ListEmptyComponent={
        <Text style={styles.emptyText}>
          Aucune commande ou article Click & Collect.
        </Text>
      }
      renderItem={({ item }) => (
        <View style={styles.card}>
          <View style={styles.rowBetween}>
            <Text style={styles.cardTitle}>
              {item.product_name || item.name || `Article #${item.id}`}
            </Text>
            <Text style={styles.badge}>{item.status || "DISPO"}</Text>
          </View>
          <Text style={styles.meta}>
            Code: {item.barcode || "—"} • Qté: {item.quantity ?? 0} • Réservé:{" "}
            {item.reserved_qty ?? 0}
          </Text>
        </View>
      )}
    />
  );
};

const styles = StyleSheet.create({
  content: { padding: 14, paddingBottom: 36 },
  center: { flex: 1, justifyContent: "center", alignItems: "center" },
  kpiRow: { flexDirection: "row", gap: 8, marginBottom: 14 },
  kpiBox: {
    flex: 1,
    backgroundColor: "#f0fdfa",
    borderRadius: 10,
    padding: 10,
    alignItems: "center",
    borderWidth: 1,
    borderColor: "#ccfbf1",
  },
  kpiVal: { fontSize: 18, fontWeight: "700", color: "#0f766e" },
  kpiLbl: { fontSize: 11, color: "#475569", marginTop: 2 },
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
  cardTitle: { fontSize: 14, fontWeight: "700", color: "#0f172a" },
  meta: { fontSize: 12, color: "#475569", marginTop: 4 },
  badge: { fontSize: 12, fontWeight: "700", color: "#0f766e" },
  rowBetween: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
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
  submitBtn: {
    backgroundColor: "#0f766e",
    borderRadius: 10,
    paddingVertical: 13,
    alignItems: "center",
    marginTop: 18,
  },
  submitText: { color: "#ffffff", fontWeight: "700", fontSize: 15 },
  emptyText: { color: "#64748b", fontSize: 13, marginVertical: 8 },
});