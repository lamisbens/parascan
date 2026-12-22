import axios from "axios";

const BASE_URL =
  process.env.EXPO_PUBLIC_API_URL || "http://192.168.189.59:8000/api";

export const api = axios.create({
  baseURL: BASE_URL,
  timeout: 15000,
  headers: {
    "Content-Type": "application/json",
  },
});

api.interceptors.response.use(
  (res) => res,
  (err) => {
    console.log("API ERROR:", {
      url: err?.config?.baseURL + (err?.config?.url || ""),
      method: err?.config?.method,
      status: err?.response?.status,
      data: err?.response?.data,
      message: err?.message,
    });
    return Promise.reject(err);
  }
);