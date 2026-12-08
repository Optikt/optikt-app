# cashea (AGENTS.md de dominio)

> Ver root `AGENTS.md` para reglas globales. Este doc solo agrega reglas de este dominio.
> Mapeo ruta→dominio: `scripts/agents-domains.json`. El check de CI avisa si este doc queda desincronizado.

## Purpose

Gestión integral del canal de financiamiento Cashea (Venezuela): catálogo configurable de planes/campañas con snapshot inmutable por orden, generación automática de cuentas por cobrar en tramos (`3`, `6` o `9` cuotas) por ciclos semanales Lunes–Domingo y conciliación bancaria de lotes semanales (BNC). Especificación maestra: `docs/specs/cashea-architecture.md`.

## Scope

`src/lib/components/cashea/**`, `src/routes/(app)/cashea/**`, `src/lib/remote/cashea/**`, `src/lib/server/cashea/**`, `src/lib/server/db/queries/cashea/**`, `src/lib/schemas/cashea*`, `src/lib/server/db/schema/cashea.ts`, `src/lib/shared/cashea*`, `src/lib/shared/enums/casheaTypes.ts`.

Owner rules:

- `sale_payments` pertenece exclusivamente a `sales` para cobros directos en tienda (contado + inicial de Cashea). ⚠️ **Prohibido insertar liquidaciones de lotes Cashea en `sale_payments`**.
- `sales.cashea_financed_amount_usd` se mantiene sincronizado en la misma `db.transaction(tx)` con `cashea_orders.financed_amount_usd` (`0` si no aplica o si la venta se cancela).

## Reglas de dominio / invarianzas

**Planes (`cashea_plans`, `server/cashea/plansCore.ts`)**

- Solo `ADMIN` y `MANAGER` pueden crear, editar, activar/desactivar o marcar el plan predeterminado (`plansCore.ts`, `remote/cashea/plans.remote.ts`); lectura de planes activos abierta a usuarios autenticados (`requireAuth`) para el wizard de ventas.
- ⚠️ Los planes **nunca se eliminan físicamente** (`ON DELETE RESTRICT` desde `cashea_orders.plan_id`): las campañas históricas (ej. `CLUB_6_SEP_4_4`, `VENEZUELA_CREO_EN_TI_4_24`) se mantienen con `isActive = false` para preservar integridad histórica sin aparecer en el selector diario.
- Exactamente un plan activo puede tener `isDefault = true` (índice único parcial `uq_cashea_plans_single_active_default` + limpieza atómica `clearDefaultCasheaPlans` en la misma `tx`). Desactivar el plan predeterminado actual está bloqueado hasta promover otro.
- Updates parciales DT26: `defaultInitialPct` distingue `0` (`0%` sin inicial, ej. `NIVEL_6`), `null` (libre según nivel del comprador, ej. `PRIMEROS_6`) y `undefined` (no modificar).

**Ciclos semanales, tramos y comisiones (`shared/casheaCalculations.ts`)**

- ⚠️ **Día de negocio en Caracas:** `orderDate` siempre se extrae en `America/Caracas` (`toCaracasISODate` en `src/lib/dates.ts`). Ciclo semanal: Lunes (`cycleStartDate`) a Domingo (`cycleEndDate = +6d`), depósito estimado Martes (`expectedPayoutDate = +8d`).
- **Partición de tramos:** `N = installmentsCount / 3` (`+0`, `+6`, `+12` semanas = `+0`, `+42`, `+84` días).
  - 6 cuotas `< 2026-10-19` (`LEGACY_HALF`): `Tramo 1 = r2(financed / 2)`, `Tramo 2 = r2(financed - Tramo 1)`.
  - 6 o 9 cuotas `>= 2026-10-19` (`POST_2026_10_19`): primeros `N - 1` tramos = `r2((Math.floor((financed / installmentsCount) * 100 + 1e-9) / 100) * 3)`; último tramo absorbe `r2(financed - sumPrior)`. Siempre `Σ grossAmountUsd === financedAmountUsd`.
- ⚠️ **Redondeo simétrico y nivel Lote Semanal (`computeCasheaBatchTotals`):**
  - `r2(v)` es simétrico respecto al signo (`Math.sign(v) * Math.round((Math.abs(v) + Number.EPSILON) * 100) / 100 || 0`).
  - Retención ISLR (2%): `r2(Math.max(0, base * (islrPct / 100) - 0.0001))` (trunca medios centavos `.XX5` como Cashea).
  - Los montos por tramo en `cashea_tranches` son estimaciones visuales individuales; la proyección de lote y `cashea_settlements` calculan **IVA, ISLR y Factoring (`SUMPRODUCT` sin redondeo intermedio por tramo) sobre el agregado del lote semanal**.
- En `cashea_settlements`: `actualReceivedUsd` es canónico obligatorio; `receivedAmountVes` y `settlementExchangeRate` son opcionales (`null` cuando se concilia con Reporte Semanal USD antes de nota bancaria en Bs); `manualAdjustmentUsd` absorbe notas de débito post-lote sin mutar cierres históricos.

**Órdenes de venta Cashea (`server/cashea/ordersCore.ts`, `queries/cashea/orders.ts`)**

- `prepareCasheaOrderForCreate` + `persistCasheaOrderOnCreate`, `syncCasheaOrderOnSaleUpdate` y `cancelCasheaOrderOnSaleCancel` corren **dentro de la `db.transaction(tx)` de la venta** y mantienen `sales.cashea_financed_amount_usd === cashea_orders.financed_amount_usd` (`0` si la venta no es Cashea, es legacy sin orden configurada, o está cancelada).
- Monto mínimo financiado: **`financedAmountUsd >= $1.00`** (`SaleCasheaConfigSchema` + `orderPayload.ts`), garantizando `gross_amount_usd > 0` en todos los tramos.
- **Protección de tramos `SETTLED`:** si la orden ya tiene al menos un tramo `SETTLED`, editar la venta solo permite cambiar `casheaReference`; intentar desactivar Cashea, cambiar plan/cuotas/inicial, total o fecha de venta falla explícitamente.
- **Toggle Cashea OFF → ON:** si ningún tramo está `SETTLED`, desactivar Cashea elimina físicamente `cashea_orders` (y cascada sus tramos `PENDING`) para que reactivar Cashea en la misma venta nunca colisione con `UNIQUE(sale_id)`.
- **Cancelación de venta:** `cancelCasheaOrderOnSaleCancel` marca `cashea_orders.status = CANCELLED`, cancela únicamente tramos `PENDING` y **preserva intactos los tramos `SETTLED`** (dinero ya depositado en un lote cerrado), poniendo `sales.cashea_financed_amount_usd = 0`.
- **Contratos compartidos hacia PR 3:** `recomputeCasheaOrderSettlementStatus(orderId, now, executor)` en `queries/cashea/orders.ts` recalcula el estado de la orden según sus tramos (`OPEN` / `PARTIALLY_SETTLED` / `SETTLED`, sin tocar `CANCELLED`).
- **UI de ventas (`components/cashea/sales/`):** `casheaSaleDraft.ts` gestiona el borrador de financiamiento en nueva venta, conversión de presupuesto y edición. En edición con orden existente, ancla `financedAnchorUsd` al cambiar ítems/total (la diferencia va a la inicial en tienda) salvo que el operador toque explícitamente los campos de Cashea. `CasheaFinancingForm.svelte` respeta modo `locked` cuando existen tramos `SETTLED`.

## Patrones locales

- Patrón shell/core (DT9): lógica transaccional en `src/lib/server/cashea/*Core.ts` con `ActionContext` explícito; remotes en `src/lib/remote/cashea/*.remote.ts` solo validan auth y delegan.
- Política No Barrels estricta: ningún `index.ts` en `components/cashea`, `remote/cashea` ni `queries/cashea`.

## Testing

- Unit puro: `src/lib/shared/casheaCalculations.spec.ts` (verificado contra filas reales de `Control_Cashea_Optikt_Definitivo.xlsx`, bordes IEEE-754, ISLR `.XX5`, rollover domingo 22:30 VET y `SUMPRODUCT` de lote), `src/lib/schemas/cashea.spec.ts`, `src/lib/server/cashea/plansCore.spec.ts`, `src/lib/server/cashea/ordersCore.spec.ts`, `src/lib/components/cashea/plans/casheaPlanForm.spec.ts` y `src/lib/components/cashea/sales/casheaSaleDraft.spec.ts`.
- Integración DB real (Testcontainers Postgres 16 + migraciones): `src/lib/server/cashea/plansCore.int.spec.ts` y `src/lib/server/cashea/ordersCore.int.spec.ts` (toggle OFF→ON sin colisión `UNIQUE(sale_id)`, protección de tramos `SETTLED` en edición/cancelación, reapertura en void de pago).

## Known gaps / tech debt

- 🟡 PRs 3–5 pendientes (`docs/specs/cashea-architecture.md` §3): vista de lotes semanales `/cashea` y conciliación BNC (PR 3, hoy `/cashea` redirige a `/cashea/plans`; usar lock transaccional por `cycle_start_date` al conciliar), integración P&L `/cash` y reportes (PR 4), y script de backfill/limpieza del Excel (PR 5).

## Planes completados

- **2026-12 · cashea-pr2-sales-flow** — Flujo completo de ventas Cashea: `saleBalance` + 7 SQLs descontando financiado, `ordersCore` transaccional con protección de tramos `SETTLED` y toggle OFF→ON, UI de financiamiento en wizard/conversión/edición/detalle, y desglose en tickera 80mm + PDF media carta (PR 2)
- **2026-12 · cashea-pr1-foundations** — Fundaciones del dominio Cashea: migración `0056` (4 tablas + `sales.cashea_financed_amount_usd` + seed de 6 planes), motor puro `casheaCalculations.ts` verificado al centavo contra el Excel y CRUD `/cashea/plans` (PR 1)
