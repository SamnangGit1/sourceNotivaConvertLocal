const API_BASE_URL = (import.meta.env.VITE_API_URL ?? (import.meta.env.DEV ? "" : "https://snamjanotiva-backend.onrender.com")).replace(/\/$/, "");

export function apiUrl(path: string): string {
  return `${API_BASE_URL}${path.startsWith("/") ? path : `/${path}`}`;
}
