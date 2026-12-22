// Where the data lives and where the sign-in is kept (web). Written by CruzCode; the app uses ./data.js.
export const baseUrl = () => import.meta.env.VITE_DATA_URL || location.origin;
export const load = async (key) => localStorage.getItem(key);
export const save = async (key, value) => (value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value));
