"use client";

import { getMaintenance, maintenanceAllows, setMaintenance, subscribeMaintenance } from "./maintenanceState.js";

let sessionGeneration = 0;
const pendingMaintenanceWrites = new Set<() => void>();
export function cancelPendingMaintenanceWrites() {
  sessionGeneration += 1;
  for (const cancel of [...pendingMaintenanceWrites]) cancel();
}

/**
 * 统一 API 请求封装。
 * - 自动附带 JSON 头；
 * - 非 2xx 抛出带服务端 error 文案的 ApiError；
 * - 401 时派发 artdb:unauthorized 事件，由 AuthGate 切回登录页。
 */
export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export function assertMaintenanceAllowed(url: string) {
  if (getMaintenance().stale && !maintenanceAllows(url)) throw new ApiError("数据已更新，旧草稿已保留，请刷新页面",409,"DATA_EPOCH_MISMATCH");
  if (getMaintenance().active && !maintenanceAllows(url)) throw new ApiError("素材库正在维护，请等待任务完成", 503, "MAINTENANCE");
}

/** Callers retain and verify their original data epoch after waiting for admission. */
export function waitForMaintenanceEnd(signal?: AbortSignal | null): Promise<void> {
  if (signal?.aborted) return Promise.reject(new DOMException("请求已取消", "AbortError"));
  if (!getMaintenance().active) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const abort = () => { cleanup(); reject(new DOMException("请求已取消", "AbortError")); };
    const unsubscribe = subscribeMaintenance(() => { if (!getMaintenance().active) { cleanup(); resolve(); } });
    const cleanup = () => { unsubscribe(); signal?.removeEventListener("abort", abort); pendingMaintenanceWrites.delete(abort); };
    pendingMaintenanceWrites.add(abort);
    signal?.addEventListener("abort", abort, { once: true });
  });
}

/** Also used by legacy response-parsing callers and XHR uploads. */
export async function observeMaintenance(response: Response) {
  if (response.status !== 503) return;
  try {
    const body = await response.clone().json();
    if (body.code === "MAINTENANCE" && body.maintenance) setMaintenance(body.maintenance);
  } catch { /* A generic proxy 503 is not a maintenance signal. */ }
}

export async function apiRequest(url: string, init?: RequestInit) {
  const generation = sessionGeneration;
  const epoch = getMaintenance().dataEpoch;
  const mutation = !["GET", "HEAD"].includes(init?.method?.toUpperCase() ?? "GET") && !maintenanceAllows(url);
  if (mutation) await waitForMaintenanceEnd(init?.signal);
  assertMaintenanceAllowed(url);
  if (mutation && epoch !== getMaintenance().dataEpoch) throw new ApiError("数据已更新，请刷新页面",409,"DATA_EPOCH_MISMATCH");
  if (generation !== sessionGeneration) throw new DOMException("登录状态已变化，请重新操作", "AbortError");
  const headers = new Headers(init?.headers);
  if (mutation && epoch) headers.set("X-ArtDB-Data-Epoch",epoch);
  const response = await fetch(url, {...init,headers});
  await observeMaintenance(response);
  // MAINTENANCE explicitly proves the write was not admitted. Do not retry arbitrary 5xx.
  if (mutation && response.status === 503) {
    const body = await response.clone().json().catch(() => null);
    if (body?.code === "MAINTENANCE") {
      if (generation !== sessionGeneration) throw new DOMException("登录状态已变化，请重新操作", "AbortError");
      await waitForMaintenanceEnd(init?.signal);
      if (getMaintenance().stale || epoch !== getMaintenance().dataEpoch) throw new ApiError("数据已更新，旧草稿已保留，请刷新页面",409,"DATA_EPOCH_MISMATCH");
      if (generation !== sessionGeneration) throw new DOMException("登录状态已变化，请重新操作", "AbortError");
      return apiRequest(url, init);
    }
  }
  if (response.status === 409) {
    const body=await response.clone().json().catch(()=>null);
    if(body?.code==="DATA_EPOCH_MISMATCH") {
      const status=await fetch("/api/maintenance").then(r=>r.json()).catch(()=>null);
      if(status?.maintenance) setMaintenance(status.maintenance);
    }
  }
  return response;
}

export function notifyUnauthorized() {
  cancelPendingMaintenanceWrites();
  window.dispatchEvent(new CustomEvent("artdb:unauthorized"));
}

async function handleResponse(response: Response, url: string): Promise<unknown> {
  // 登录/初始化/状态接口自身的 401 由调用方展示具体错误，不触发全局“会话过期”跳转；
  // 其余 /api/auth/*（me、logout）返回 401 仍代表会话失效，需要跳回登录页
  const isAuthFormEndpoint = url.includes("/api/auth/login") || url.includes("/api/auth/setup") || url.includes("/api/auth/status");
  if (response.status === 401 && !isAuthFormEndpoint) notifyUnauthorized();
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // 非 JSON 响应（如媒体 404），保留 null
  }
  if (!response.ok) {
    const message = (body as { error?: string } | null)?.error || `请求失败（${response.status}）`;
    throw new ApiError(message, response.status, (body as {code?: string} | null)?.code);
  }
  return body;
}

export async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await apiRequest(url, {
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
  });
  return (await handleResponse(response, url)) as T;
}

/** FormData 请求（上传/替换图片），不设置 JSON 头。 */
export async function apiForm<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await apiRequest(url, init);
  return (await handleResponse(response, url)) as T;
}
