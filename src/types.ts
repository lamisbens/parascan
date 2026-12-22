export type BatchStatus = "OK" | "EXPIRING_SOON" | "EXPIRED";

export interface Batch {
  id: number;
  product: number;
  product_name: string;
  product_barcode: string;
  lot_number: string;
  quantity: number;
  expiry_date: string;
  status: BatchStatus;
  created_at: string;
}

export interface Product {
  id: number;
  barcode: string;
  name: string;
  category: string;
  min_stock: number;
  total_quantity: number;
  batches: Batch[];
  created_at: string;
}

export interface LowStockItem {
  id: number;
  name: string;
  total_qty: number;
  min_stock: number;
}

export interface AlertsResponse {
  expiring_or_expired: Batch[];
  low_stock: LowStockItem[];
}