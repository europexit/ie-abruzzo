/**
 * @file UI.js
 * @description Dynamic Form and UI Utility Library for Woosh SmartPage.
 * Provides form-to-JSON serialization, JSON-to-form hydration, return-key suppression,
 * readonly state management, and shorthand date parsing/formatting.
 *
 * @license AGPL-3.0-only
 */

const returnKeyHandled = new WeakSet();
const shorthandHandled = new WeakSet();

/**
 * Prevents unintentional form submission when pressing the Enter key on inputs.
 * @param {HTMLFormElement} form
 */
export function ignoreReturnKey(form) {
  if (!form) return;
  const inputs = form.querySelectorAll("input");
  inputs.forEach((input) => {
    if (returnKeyHandled.has(input)) return;
    returnKeyHandled.add(input);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && input.type !== "submit" && input.type !== "button") {
        event.preventDefault();
      }
    });
  });
}

/**
 * Serializes form field data into a nested JSON object supporting PHP/bracket style names (e.g. `team[nome]`).
 * @param {HTMLFormElement} form
 * @returns {Object} Clean nested JSON object representation of the form.
 */
export function formToJson(form) {
  if (!form) return {};
  const formData = new FormData(form);
  const data = {};
  for (const [key, value] of formData.entries()) {
    const isArrayPush = key.endsWith("[]");
    const keys = key.split(/\]\[|\[|\]/).filter((part) => part !== "");
    if (keys.length === 0) continue;

    let obj = data;
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (i === keys.length - 1) {
        if (isArrayPush) {
          obj[k] = Array.isArray(obj[k])
            ? [...obj[k], value]
            : Object.prototype.hasOwnProperty.call(obj, k)
              ? [obj[k], value]
              : [value];
        } else if (Object.prototype.hasOwnProperty.call(obj, k)) {
          obj[k] = [].concat(obj[k], value);
        } else {
          obj[k] = value;
        }
      } else {
        if (!obj[k] || typeof obj[k] !== "object" || Array.isArray(obj[k])) {
          obj[k] = {};
        }
        obj = obj[k];
      }
    }
  }
  return data;
}

/**
 * Populates form inputs, textareas, and select elements from a JSON record object.
 * Strips prefix and bracket wrappers from input IDs to match object keys.
 * @param {Object} rec - Source record
 * @param {HTMLFormElement} form - Target form element
 * @param {string} prefix - Optional namespace prefix to strip from field IDs (e.g. 'team')
 */
export function JsonToForm(rec, form, prefix = "") {
  if (!rec || !form) return;
  const elements = Array.from(form.querySelectorAll("input"))
    .concat(Array.from(form.querySelectorAll("textarea")))
    .concat(Array.from(form.querySelectorAll("select")));

  elements.forEach((i) => {
    const rawKey = i.id || i.name || "";
    const withoutPrefix =
      prefix && rawKey.startsWith(prefix) ? rawKey.slice(prefix.length) : rawKey;
    const key = withoutPrefix.replace(/\[([^\]]+)\]/, "$1");
    if (Object.prototype.hasOwnProperty.call(rec, key)) {
      if (i.type === "checkbox") {
        i.checked = Boolean(rec[key]);
      } else if (i.type === "radio") {
        i.checked = i.value === String(rec[key]);
      } else {
        i.value = rec[key] !== null && rec[key] !== undefined ? rec[key] : "";
      }
    }
  });
}

/**
 * Disables all elements in a form except those with the 'alwaysRW' class.
 * @param {HTMLFormElement} form
 */
export function makeFormReadonly(form) {
  if (!form) return;
  const elements = form.elements;
  for (let i = 0, len = elements.length; i < len; ++i) {
    const e = elements[i];
    if (!e.classList.contains("alwaysRW")) {
      e.disabled = true;
      e.classList.add("readonly");
    }
  }
}

/**
 * Re-enables form elements previously marked readonly.
 * @param {HTMLFormElement} form
 */
export function makeFormRW(form) {
  if (!form) return;
  const elements = form.elements;
  for (let i = 0, len = elements.length; i < len; ++i) {
    const e = elements[i];
    if (e.classList.contains("readonly")) {
      e.disabled = false;
      e.classList.remove("readonly");
    }
  }
}

/**
 * Formats a date/time value into UK locale date format (DD/MM/YYYY).
 * @param {string|number|Date} datetime
 * @returns {string}
 */
export function asDate(datetime) {
  if (!datetime) return "";
  const d = new Date(datetime);
  if (isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-GB", {
    year: "numeric",
    month: "numeric",
    day: "numeric",
  });
}

/**
 * Formats a date/time value into standard database ISO date format (YYYY-MM-DD).
 * @param {string|number|Date} datetime
 * @returns {string}
 */
export function asDbDate(datetime) {
  if (!datetime) return "";
  const d = new Date(datetime);
  if (isNaN(d.getTime())) return "";
  return d.toISOString().slice(0, 10);
}

/**
 * Expands 2-digit shorthand years into a 4-digit century year.
 * @param {string|number} year
 * @returns {number}
 */
export function addCentury(year) {
  const y = parseInt(year, 10);
  if (isNaN(y)) return (new Date()).getFullYear();
  if (y > 99) {
    return y;
  }
  const currYear = parseInt(
    new Date().toLocaleDateString("en-GB", { year: "numeric" }),
    10
  );
  const t = (currYear - 17) % 100; // threshold
  let cent = parseInt(currYear / 100, 10);
  if (y > t) {
    cent = cent - 1;
  }
  return cent * 100 + y;
}

/**
 * Parses shorthand date entries like DD/MM/YY, DD-MM-YYYY, DD.MM.YY into an ISO 8601 string.
 * @param {string} input - Shorthand user input
 * @returns {string} ISO 8601 date string (e.g. '2026-10-22T00:00:00.000Z') or empty string if invalid.
 */
export function parseShorthandDate(input) {
  if (!input || typeof input !== "string") return "";
  const trimmed = input.trim();
  const data_regexp = /(\d{1,2})[-/ \.](\d{1,2})[-/ \.](\d{4}|\d{2})\s*$/;
  const match = trimmed.match(data_regexp);
  if (match && match.length === 4) {
    let year = match[3];
    if (year.length === 2) {
      year = addCentury(year);
    }
    const month = match[2].padStart(2, "0");
    const day = match[1].padStart(2, "0");
    return `${year}-${month}-${day}T00:00:00.000Z`;
  }
  return "";
}

/**
 * Attaches shorthand date expansion on input blur.
 * @param {HTMLInputElement} input
 */
export function attachShorthandDateHandler(input) {
  if (!input || shorthandHandled.has(input)) return;
  shorthandHandled.add(input);
  input.addEventListener("blur", () => {
    const val = input.value.trim();
    if (!val) return;
    const iso = parseShorthandDate(val);
    if (iso) {
      input.value = asDate(iso);
      input.dataset.isoDate = iso;
    }
  });
}
