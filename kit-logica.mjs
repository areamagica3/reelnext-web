// Kit ReelNext (producto descargable): lógica pura, sin red ni base de datos. Tiene pruebas en kit-logica.test.mjs.
import crypto from "node:crypto";

/** Precio por defecto (cambio 283: $9.000 sin oferta). Si lanzamiento < lista, hay oferta hasta «hasta» y después rige la lista. El navegador no decide nada. */
export const PRECIOS = Object.freeze({ lanzamiento: 9000, lista: 9000, hasta: Date.parse("2027-01-10T23:59:59-03:00") });

export function precioActual(ahora = Date.now(), p = PRECIOS) {
  const enOferta = ahora <= p.hasta && p.lanzamiento < p.lista; // sin diferencia de precio no hay oferta
  const precio = enOferta ? p.lanzamiento : p.lista;
  return { precio, lista: p.lista, enOferta, hasta: p.hasta, descuento: enOferta ? Math.floor((1 - p.lanzamiento / p.lista) * 100) : 0 };
}

/** Referencia propia de cada intento de compra: «kit-» y 24 caracteres al azar (imposible de adivinar). */
export const nuevaReferencia = () => "kit-" + crypto.randomBytes(12).toString("hex");
export const esReferenciaDelKit = (ref) => /^kit-[0-9a-f]{24}$/.test(String(ref || ""));

/**
 * ¿El pago que devolvió Mercado Pago es una compra válida del kit para esta referencia y este monto?
 * Devuelve "aprobado", "pendiente", "devuelto", "rechazado" o "no" (no es nuestro, no coincide o falta algo).
 */
export function evaluarPago(pago, { ref, monto }) {
  if (!pago || !esReferenciaDelKit(ref) || String(pago.external_reference || "") !== ref) return "no";
  if (String(pago.currency_id || "") !== "ARS") return "no";
  if (!(Number(pago.transaction_amount) + 0.01 >= Number(monto))) return "no";
  const st = String(pago.status || "");
  if (st === "approved") return Number(pago.transaction_amount_refunded || 0) > 0 ? "devuelto" : "aprobado";
  if (st === "pending" || st === "in_process" || st === "authorized") return "pendiente";
  if (st === "refunded" || st === "charged_back") return "devuelto";
  return "rechazado";
}

/** Firma de un link de descarga (el código es público: sin la clave del servidor no se puede fabricar un link). */
export const firmar = (clave, ...partes) => crypto.createHmac("sha256", clave).update(partes.join("|")).digest("hex").slice(0, 32);
export const firmaValida = (clave, firma, ...partes) => {
  const buena = firmar(clave, ...partes);
  return typeof firma === "string" && firma.length === buena.length && crypto.timingSafeEqual(Buffer.from(firma), Buffer.from(buena));
};

/** Código de trámite del botón de arrepentimiento (Res. 424/2020): fácil de dictar, sin letras que se confundan. */
export function codigoArrepentimiento() {
  const letras = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const b = crypto.randomBytes(8);
  return "ARR-" + Array.from(b, (x) => letras[x % letras.length]).join("");
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
/** Datos del formulario de arrepentimiento, limpios. Devuelve { ok, datos } o { ok: false, error }. */
export function validarArrepentimiento(c = {}) {
  const nombre = String(c.nombre || "").trim().slice(0, 120);
  const email = String(c.email || "").trim().toLowerCase().slice(0, 160);
  const operacion = String(c.operacion || "").replace(/\D/g, "").slice(0, 20);
  const motivo = String(c.motivo || "").trim().slice(0, 1000);
  if (!nombre) return { ok: false, error: "Escribí tu nombre." };
  if (!EMAIL_RE.test(email)) return { ok: false, error: "Escribí un correo válido para responderte." };
  if (!operacion) return { ok: false, error: "Escribí el número de operación de Mercado Pago (está en el comprobante)." };
  return { ok: true, datos: { nombre, email, operacion, motivo } };
}

/** Tope simple por clave (por ejemplo, la IP): `cuantos` pedidos cada `ventanaMs`. */
export function limitador(cuantos, ventanaMs) {
  const mapa = new Map();
  return (clave, ahora = Date.now()) => {
    const lista = (mapa.get(clave) || []).filter((t) => ahora - t < ventanaMs);
    if (lista.length >= cuantos) {
      mapa.set(clave, lista);
      return false;
    }
    lista.push(ahora);
    mapa.set(clave, lista);
    if (mapa.size > 5000) mapa.clear();
    return true;
  };
}

/** Precios que carga el administrador: el que se cobra (lanzamiento) y el de antes (lista), en pesos enteros. */
export function validarPrecios(c = {}) {
  const lanzamiento = Math.round(Number(c.lanzamiento));
  const lista = Math.round(Number(c.lista));
  if (!Number.isFinite(lanzamiento) || lanzamiento < 1000 || lanzamiento > 10_000_000) return { ok: false, error: "El precio que se cobra tiene que estar entre $1.000 y $10.000.000." };
  if (!Number.isFinite(lista) || lista < lanzamiento || lista > 10_000_000) return { ok: false, error: "El precio de antes tiene que ser igual o mayor que el que se cobra." };
  return { ok: true, precios: { lanzamiento, lista } };
}
