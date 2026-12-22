import { BatchStatus } from "../types";

export type ExecutiveTab = "radar" | "cycle" | "collect";

export interface ExecutiveForecastItem {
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

export interface RadarSeasonalityItem {
  label: string;
  score?: number;
  note?: string;
}

export interface RadarDeadStockItem {
  product_id?: number;
  name: string;
  total_qty?: number;
}

export interface RadarResponse {
  health_score?: number;
  risk_loss?: number;
  flash_j14?: number;
  seasonality?: RadarSeasonalityItem[];
  dead_stock?: RadarDeadStockItem[];
  items?: ExecutiveForecastItem[];
}

export interface ClickCollectItem {
  id: number | string;
  product_name?: string;
  name?: string;
  barcode?: string;
  quantity?: number;
  reserved_qty?: number;
  status?: string;
}

export interface ExecutiveBatchRef {
  id: number;
  product: number;
  product_name?: string;
  lot_number: string;
  quantity: number;
  expiry_date: string;
  status: BatchStatus;
}