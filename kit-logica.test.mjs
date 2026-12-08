// node --test kit-logica.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { PRECIOS, codigoArrepentimiento, esReferenciaDelKit, evaluarPago, firmaValida, firmar, limitador, nuevaReferencia, precioActual, validarArrepentimiento } from "./kit-logica.mjs";

test("precio: $9.000 sin oferta por defecto; con oferta, lanzamiento hasta el 10/01 23:59 de Argentina y lista desde el 11/01", () => {
  const d = precioActual(Date.parse("2026-12-08T12:00:00-03:00"));
  assert.equal(d.precio, 9000);
  assert.equal(d.enOferta, false);
  assert.equal(d.descuento, 0);
  const oferta = { ...PRECIOS, lanzamiento: 35000, lista: 60000 };
  assert.equal(precioActual(Date.parse("2026-12-01T12:00:00-03:00"), oferta).precio, 35000);
  assert.equal(precioActual(Date.parse("2027-01-10T23:59:00-03:00"), oferta).precio, 35000);
  assert.equal(precioActual(Date.parse("2027-01-11T00:00:01-03:00"), oferta).precio, 60000);
  assert.equal(precioActual(Date.parse("2026-12-01T12:00:00-03:00"), oferta).descuento, 41);
  assert.equal(precioActual(Date.parse("2027-02-01T12:00:00-03:00"), oferta).descuento, 0);
});

test("referencias del kit: propias, al azar y verificables", () => {
  const r = nuevaReferencia();
  assert.ok(esReferenciaDelKit(r));
  assert.notEqual(r, nuevaReferencia());
  assert.ok(!esReferenciaDelKit("rs-12-abc"));
  assert.ok(!esReferenciaDelKit("kit-123"));
});

test("evaluarPago: solo aprueba si coinciden referencia, moneda, monto y estado", () => {
  const ref = nuevaReferencia();
  const base = { external_reference: ref, currency_id: "ARS", transaction_amount: 35000, status: "approved" };
  assert.equal(evaluarPago(base, { ref, monto: 35000 }), "aprobado");
  assert.equal(evaluarPago({ ...base, external_reference: nuevaReferencia() }, { ref, monto: 35000 }), "no");
  assert.equal(evaluarPago({ ...base, currency_id: "USD" }, { ref, monto: 35000 }), "no");
  assert.equal(evaluarPago({ ...base, transaction_amount: 100 }, { ref, monto: 35000 }), "no");
  assert.equal(evaluarPago({ ...base, status: "pending" }, { ref, monto: 35000 }), "pendiente");
  assert.equal(evaluarPago({ ...base, status: "in_process" }, { ref, monto: 35000 }), "pendiente");
  assert.equal(evaluarPago({ ...base, status: "rejected" }, { ref, monto: 35000 }), "rechazado");
  assert.equal(evaluarPago({ ...base, status: "refunded" }, { ref, monto: 35000 }), "devuelto");
  assert.equal(evaluarPago({ ...base, status: "charged_back" }, { ref, monto: 35000 }), "devuelto");
  assert.equal(evaluarPago({ ...base, transaction_amount_refunded: 35000 }, { ref, monto: 35000 }), "devuelto");
  assert.equal(evaluarPago(null, { ref, monto: 35000 }), "no");
});

test("firma de links: sin la clave no se puede fabricar", () => {
  const f = firmar("clave", "123", "kit-x", "kit");
  assert.ok(firmaValida("clave", f, "123", "kit-x", "kit"));
  assert.ok(!firmaValida("otra", f, "123", "kit-x", "kit"));
  assert.ok(!firmaValida("clave", f, "124", "kit-x", "kit"));
  assert.ok(!firmaValida("clave", undefined, "123", "kit-x", "kit"));
});

test("arrepentimiento: código y validación del formulario", () => {
  assert.match(codigoArrepentimiento(), /^ARR-[A-HJ-NP-Z2-9]{8}$/);
  assert.deepEqual(validarArrepentimiento({ nombre: " Ana ", email: "ANA@x.com", operacion: "192 340-981552", motivo: "" }), {
    ok: true,
    datos: { nombre: "Ana", email: "ana@x.com", operacion: "192340981552", motivo: "" },
  });
  assert.equal(validarArrepentimiento({ nombre: "Ana", email: "mal", operacion: "1" }).ok, false);
  assert.equal(validarArrepentimiento({ nombre: "Ana", email: "a@b.co", operacion: "" }).ok, false);
});

test("limitador: corta al pasar el tope dentro de la ventana", () => {
  const ok = limitador(2, 1000);
  assert.ok(ok("ip", 0));
  assert.ok(ok("ip", 10));
  assert.ok(!ok("ip", 20));
  assert.ok(ok("ip", 1500));
  assert.ok(ok("otra", 20));
});

import { validarPrecios } from "./kit-logica.mjs";
test("precios del administrador: el que se cobra no puede superar al de antes", () => {
  assert.deepEqual(validarPrecios({ lanzamiento: "35000", lista: 60000 }), { ok: true, precios: { lanzamiento: 35000, lista: 60000 } });
  assert.equal(validarPrecios({ lanzamiento: 70000, lista: 60000 }).ok, false);
  assert.equal(validarPrecios({ lanzamiento: 10, lista: 60000 }).ok, false);
  assert.equal(validarPrecios({}).ok, false);
  // sin diferencia de precio no hay oferta (ni porcentaje)
  const p = precioActual(Date.parse("2026-12-01T12:00:00-03:00"), { ...PRECIOS, lanzamiento: 50000, lista: 50000 });
  assert.equal(p.enOferta, false);
  assert.equal(p.precio, 50000);
  const q = precioActual(Date.parse("2026-12-01T12:00:00-03:00"), { ...PRECIOS, lanzamiento: 30000, lista: 60000 });
  assert.equal(q.descuento, 50);
});
