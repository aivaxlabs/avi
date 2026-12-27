// 2026-12-27: Browsers may deny even the localStorage getter. Keep UI preferences usable
// for this page without replacing the browser's storage or handling credentials here.
const temporary = new Map();

export const localPreferences = {
  getItem(key) {
    if (temporary.has(key)) return temporary.get(key);
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem(key, value) {
    try {
      window.localStorage.setItem(key, value);
      temporary.delete(key);
    } catch {
      temporary.set(key, String(value));
    }
  },
  removeItem(key) {
    try {
      window.localStorage.removeItem(key);
      temporary.delete(key);
    } catch {
      temporary.set(key, null);
    }
  },
};
