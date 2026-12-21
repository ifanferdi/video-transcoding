import axios from "axios";
import { API_URL } from "@/config/config";

/**
 * Client HTTP ke backend (origin dari `API_URL`).
 *
 * Backend harus mengizinkan origin dev client di CORS_ORIGINS-nya, karena
 * browser request lintas origin langsung ke API.
 */
export const apiServer = axios.create({
  baseURL: API_URL,
  headers: { "Content-Type": "application/json" },
});

apiServer.interceptors.request.use((request) => {
  if (typeof window === "undefined" && request.method && !["get", "head", "options"].includes(request.method.toLowerCase())) {
    const token = process.env.OPERATOR_TOKEN;
    if (!token) throw new Error("OPERATOR_TOKEN is not configured.");
    request.headers.set("Authorization", `Bearer ${token}`);
  }
  return request;
});
