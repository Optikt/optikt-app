---
plan name: cashea-pr3-weekly-batches
plan description: Módulo operativo /cashea con proyección y conciliación bancaria de lotes semanales (BNC), anulación auditada, resumen de activo por cobrar Cashea y listado de órdenes
plan status: active
---

# Cashea PR 3 (Lotes Semanales, Conciliación Bancaria y Órdenes) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reemplazar la redirección temporal de `/cashea` por el centro operativo completo de Cashea: proyección semanal Lunes–Domingo con cálculo a nivel de lote idéntico a `Proyeccion_Lotes_Semanales`, conciliación bancaria BNC con redondeo `±$0.01`, ajustes manuales y Bs/tasa opcionales, anulación segura de liquidaciones y listado auditable de órdenes Cashea.

**Architecture:** Siguiendo DT9 (`UI → remote → server/cashea/settlementsCore.ts → db/queries/cashea/{batches,ordersList}.ts → Drizzle`), agrupamos los tramos `PENDING` por `cycle_start_date` aplicando `computeCasheaBatchTotals` (IVA, ISLR y `SUMPRODUCT` de factoring sobre el agregado del lote), serializamos escrituras concurrentes por ciclo con `pg_advisory_xact_lock`, sincronizamos el estado de cada `cashea_order` vía `recomputeCasheaOrderSettlementStatus` (creado en PR 2), y exponemos `getCasheaReceivableSummary` para que `/cashea` (PR 3), `/cash` y `/dashboard` (PR 4) compartan exactamente las mismas cifras.

**Tech Stack:** SvelteKit (Svelte 5 runes), Drizzle ORM (PostgreSQL 16 + Testcontainers), Zod 4, Tailwind CSS 4, `@lucide/svelte`, Vitest.

**Spec:** `docs/specs/cashea-architecture.md` (§1.2–§1.4, §3, §4)

## Global Constraints

- **No Barrels (`AGENTS.md`):** Importar siempre del módulo definitorio (`$lib/utils/format`, `$lib/server/audit/auditService`, `$lib/shared/enums/paymentMethods`, `$lib/components/ui/ConfirmModal.svelte`, `$lib/components/ui/SegmentedToggle.svelte`). Prohibido crear `index.ts` o importar desde barrels legacy.
- **Gate de tamaño de archivo (`scripts/check-file-size.sh`):** Mantener todos los archivos nuevos `.ts`/`.svelte` `<= 290` líneas (`< 300` warn) y ningún archivo tocado `> 520` líneas.
- **Cálculo autoritativo a nivel Lote Semanal (`docs/specs/cashea-architecture.md` §1.3.2):** Jamás sumar `tranche.techServiceIvaUsd`, `tranche.techServiceIslrRetainedUsd` ni `tranche.factoringFeeUsd` individuales para proyectar o liquidar un lote; pasar siempre los tramos del ciclo a `computeCasheaBatchTotals(tranches, { manualAdjustmentUsd, actualReceivedUsd })`.
- **Timestamp de liquidación sin rollover UTC (`paidAt`):** El formulario captura `paidDate` (`YYYY-MM-DD`, default `toCaracasISODate(nowISO())`) y `settlementsCore.ts` persiste `paidAt = `${paidDate}T12:00:00-04:00`` (`16:00:00Z`), garantizando que el día calendario sea idéntico tanto en `America/Caracas` como en agregaciones UTC de `/cash` y `/reports` (PR 4).
- **Concurrencia, Transacciones y Auditoría:** Dentro de `db.transaction(tx)`, tomar `lockCasheaBatchCycle(cycleStartDate, tx)` primero, luego bloquear tramos `PENDING` (`FOR UPDATE`), escribir liquidación + tramos + `recomputeCasheaOrderSettlementStatus`, y registrar `auditService.logCreate/logUpdate('cashea_settlement', ...)` **fuera** de la transacción. Prohibido insertar filas en `sale_payments` y prohibido correr `pnpm db:migrate` / `pnpm db:push`.
- **Tooltips y Navegación (`AGENTS.md`):** Usar `TriggerTooltip` con `aria-disabled` (nunca `disabled` nativo ni `title` nativo) y envolver rutas internas con `resolve(...)` de `$app/paths`.

## Cross-PR Contracts

- **Consumes from PR 1 & PR 2:**
  - PR 1: `casheaSettlements`, `casheaTranches`, `casheaOrders`, `casheaPlans` (`src/lib/server/db/schema/cashea.ts`), `computeCasheaBatchTotals` & `r2` (`src/lib/shared/casheaCalculations.ts`), `toCaracasISODate`, `nowISO` (`src/lib/dates.ts`), `getCasheaPlans` (`src/lib/server/db/queries/cashea/plans.ts`).
  - PR 2: `recomputeCasheaOrderSettlementStatus(orderId, now, executor?)` y `CasheaOrderWithTranches` (`src/lib/server/db/queries/cashea/orders.ts`), `'src/lib/components/cashea/**/*.ts'` en `vite.config.ts` `coverage.include`.
- **Produces for PR 4:**
  - `src/lib/server/db/queries/cashea/batches.ts`:
    ```ts
    export interface CasheaNextCyclePreview {
    	cycleStartDate: string;
    	cycleEndDate: string;
    	expectedPayoutDate: string;
    	tranchesCount: number;
    	grossFinancedUsd: number;
    	expectedNetUsd: number;
    }
    export interface CasheaReceivableSummary {
    	pendingOrdersCount: number;
    	pendingTranchesCount: number;
    	pendingGrossUsd: number;
    	pendingExpectedNetUsd: number;
    	nextCycle: CasheaNextCyclePreview | null;
    }
    export async function getCasheaReceivableSummary(executor?: DbOrTx): Promise<CasheaReceivableSummary>;
    ```
    Consumido directamente por `queries/cash/pipeline.ts` y `routes/(app)/dashboard/+page.server.ts` en **PR 4**.

## Review Focus

1. **Doble clic o conciliación concurrente del mismo ciclo semanal (`cycleStartDate`):** Dos llamadas simultáneas a `settleCasheaBatchCore` para `2026-11-23` con los mismos `trancheIds` deben serializarse con `lockCasheaBatchCycle`; la primera concilia y la segunda encuentra esos tramos ya `SETTLED` tras el lock y falla limpiamente con `'Algunos tramos cambiaron de estado. Recarga el lote e intenta de nuevo.'` sin crear un `cashea_settlement` vacío ni duplicado (cubierto en Task 2).
2. **Desviación `SUMPRODUCT` vs suma por tramo en lote semanal:** Un lote con 2 tramos de `$33.35` al `4%` de factoring debe registrar `factoringTotalUsd = $2.67` (`r2(2.668)`), jamás `$2.66` (`1.33 + 1.33`), y cuadrar `roundingAdjustmentUsd = r2(actualReceivedUsd - r2(expectedNetUsd + manualAdjustmentUsd))` incluso cuando `roundingAdjustmentUsd` o `manualAdjustmentUsd` son negativos (cubierto en Tasks 2 y 3).
3. **Conciliación en USD sin nota bancaria en Bs vs con Bs/tasa:** `receivedAmountVes` y `settlementExchangeRate` deben aceptarse ambos `null`/`undefined` (ej. Semana 14 conciliada con Reporte Semanal USD), pero si se informa uno sin el otro o con valor `<= 0` debe rechazarse; y si `manualAdjustmentUsd !== 0`, `adjustmentNotes` (mín. 3 chars) es obligatorio (cubierto en Tasks 1 y 3).
4. **Anulación de lote (`voidCasheaSettlementCore`) sobre órdenes abiertas vs órdenes de ventas canceladas post-lote:** Al anular un `cashea_settlement`, sus tramos vuelven a `PENDING` (`settlementId = null`, `settledAt = null`) para permitir re-conciliar el lote corregido; las órdenes activas recalculan su estado (`SETTLED → PARTIALLY_SETTLED | OPEN`), mientras que una orden con `cancelledAt !== null` permanece en `CANCELLED` (cubierto en Task 2).
6. **Tramos explícitos (`trancheIds`) y venta creada con el modal abierto:** El modal envía los `trancheIds` pre-marcados (todos los `PENDING` del ciclo, desmarcables uno a uno). Si entre abrir el modal y confirmar entra una venta nueva al ciclo, ese tramo **no** se concilia (no venía en `trancheIds`); si algún `trancheId` ya no está `PENDING` o no pertenece a `cycleStartDate` tras el lock, se rechaza todo con `'Algunos tramos cambiaron de estado. Recarga el lote e intenta de nuevo.'`; los tramos desmarcados siguen `PENDING` y aparecen en la proyección del mismo ciclo para conciliarse después (cubierto en Tasks 1–3).
7. **Completar datos BNC después de conciliar (`updateCasheaSettlementMetadataCore`):** Un lote conciliado solo con el reporte USD (Semana 14, `$887.25`) debe poder completar `bankReference`, `receivedAmountVes` + `settlementExchangeRate` (en pareja) y `notes` sin anular; el comando no toca montos USD, comisiones, `paidAt` ni tramos, solo persiste los campos cambiados (DT26 `buildChangedFields`; sin cambios ⇒ sin `UPDATE` ni audit) y rechaza lotes anulados (cubierto en Tasks 1, 2 y 4).
5. **Re-conciliación limpia tras anular un lote y tramos rezagados:** Como `cashea_settlements` conserva los lotes anulados con `voidedAt IS NOT NULL`, `getCasheaWeeklyBatches` debe mostrar el ciclo nuevamente como `PENDING` para poder re-conciliarlo (asignando el siguiente `settlementNumber` de secuencia) y permitir filtrar opcionalmente lotes anulados para auditoría (cubierto en Tasks 1 y 2).

## File Map

- **Schemas y Queries de Lotes Semanales y Listado de Órdenes (Task 1):**
  - Modify: `src/lib/schemas/cashea.ts` (+ `src/lib/schemas/cashea.spec.ts`)
  - Create: `src/lib/server/db/queries/cashea/batches.ts`
  - Create: `src/lib/server/db/queries/cashea/ordersList.ts`
  - Modify: `src/lib/components/history/display-utils.ts` (+ `display-utils.spec.ts`)
- **Core Transaccional de Liquidaciones y Remotes (Task 2):**
  - Create: `src/lib/server/cashea/settlementsCore.ts` (+ `settlementsCore.spec.ts` & `settlementsCore.int.spec.ts`)
  - Create: `src/lib/remote/cashea/batches.remote.ts`
- **UI `/cashea` (Lotes Semanales, Modal Conciliar, Drawer Detalle, Anulación y Pestaña Órdenes) + Docs (Tasks 3 & 4):**
  - Create: `src/lib/components/cashea/batches/settleCasheaBatchForm.ts` (+ `settleCasheaBatchForm.spec.ts`)
  - Create: `src/lib/components/cashea/batches/SettleCasheaBatchModal.svelte`
  - Create: `src/lib/components/cashea/batches/CasheaBatchList.svelte`
  - Create: `src/lib/components/cashea/batches/CasheaBatchDetailDrawer.svelte`
  - Create: `src/lib/components/cashea/batches/CasheaOrdersTable.svelte`
  - Modify: `src/routes/(app)/cashea/+page.server.ts`
  - Create: `src/routes/(app)/cashea/+page.svelte`
  - Modify: `src/routes/(app)/cashea/plans/+page.svelte` (enlace `← Volver a Lotes Cashea`)
  - Modify: `docs/agents/cashea.md` & `docs/agents/history.md`

---

### Task 1: Schemas de Liquidación/Listado y Queries `batches.ts` + `ordersList.ts`

**Files:**
- Modify: `src/lib/schemas/cashea.ts`
- Test: `src/lib/schemas/cashea.spec.ts`
- Create: `src/lib/server/db/queries/cashea/batches.ts`
- Create: `src/lib/server/db/queries/cashea/ordersList.ts`
- Modify: `src/lib/components/history/display-utils.ts`
- Test: `src/lib/components/history/display-utils.spec.ts`

**Interfaces:**
- Consumes: `casheaSettlements`, `casheaTranches`, `casheaOrders`, `casheaPlans`, `sales`, `customers`, `users` (`src/lib/server/db/schema/*`), `computeCasheaBatchTotals` (`src/lib/shared/casheaCalculations.ts`), `PaymentMethod` (`src/lib/shared/enums/paymentMethods.ts`).
- Produces:
  - `src/lib/schemas/cashea.ts`:
    - `ListCasheaBatchesSchema`: `{ status?: 'ALL' | 'PENDING' | 'SETTLED'; dateFrom?: string; dateTo?: string; includeVoided?: boolean }`
    - `SettleCasheaBatchSchema`: `{ cycleStartDate: YYYY-MM-DD; trancheIds: z.array(z.uuid()).min(1, 'Seleccione al menos un tramo'); paidDate: YYYY-MM-DD; paymentMethod?: PaymentMethod (default TRANSFERENCIA_BS); bankName?: string (default 'BNC', 2..80); bankReference: string (trim 2..100); actualReceivedUsd: number (> 0); receivedAmountVes?: number | null (> 0); settlementExchangeRate?: number | null (> 0); manualAdjustmentUsd?: number (default 0, finite); adjustmentNotes?: string | null (max 1000); notes?: string | null (max 1000) }` con `.superRefine`:
      1. `(receivedAmountVes != null) !== (settlementExchangeRate != null)` → error `"Debe indicar tanto el monto en Bs como la tasa de liquidación, o dejar ambos vacíos"`.
      2. `Math.abs(manualAdjustmentUsd ?? 0) > 0.0001 && (!adjustmentNotes || adjustmentNotes.trim().length < 3)` → error `"Explique el motivo del ajuste manual (mín. 3 caracteres)"`.
    - `VoidCasheaSettlementSchema`: `{ id: z.uuid(); voidReason: string (trim 3..500) }`.
    - `UpdateCasheaSettlementMetadataSchema`: `{ id: z.uuid(); bankReference?: string (trim 2..100); receivedAmountVes?: number | null (> 0); settlementExchangeRate?: number | null (> 0); notes?: string | null (max 1000) }` con la misma co-validación VES/tasa (ambos presentes o ambos `null`/omitidos).
    - `ListCasheaOrdersSchema`: `{ page?: int >= 1 (default 1); perPage?: int 1..100 (default 25); search?: string; status?: CasheaOrderStatus; planId?: uuid; dateFrom?: YYYY-MM-DD; dateTo?: YYYY-MM-DD }`.
  - `src/lib/server/db/queries/cashea/batches.ts`:
    - `CasheaBatchTrancheDetail` (tramo + `orderNumber`, `saleId`, `customerName`, `customerIdNumber`, `casheaReference`, `snapshotPlanName`, `installmentsCount`, `orderDate`).
    - `CasheaWeeklyBatchView` (unifica ciclos proyectados `kind: 'PROJECTED'` calculados con `computeCasheaBatchTotals` y liquidaciones `kind: 'SETTLED' | 'VOIDED'` con `settledByName`/`voidedByName` y sus `tranches: CasheaBatchTrancheDetail[]`).
    - `lockCasheaBatchCycle(cycleStartDate: string, executor?: DbOrTx): Promise<void>`
    - `getPendingTranchesByIdsLocked(cycleStartDate: string, trancheIds: string[], executor: DbOrTx): Promise<CasheaTranche[]>` (`FOR UPDATE`, filtra `id IN trancheIds AND cycle_start_date = cycleStartDate AND status = 'PENDING'`; el core compara `rows.length === new Set(trancheIds).size`)
    - `updateCasheaSettlementMetadataRow(id: string, changes: Partial<Pick<NewCasheaSettlement, 'bankReference' | 'receivedAmountVes' | 'settlementExchangeRate' | 'notes'>>, now: string, executor?: DbOrTx): Promise<CasheaSettlement | null>` (`WHERE voided_at IS NULL`)
    - `getCasheaWeeklyBatches(filters?: ListCasheaBatchesInput, executor?: DbOrTx): Promise<CasheaWeeklyBatchView[]>`
    - `getCasheaReceivableSummary(executor?: DbOrTx): Promise<CasheaReceivableSummary>`
    - `findCasheaSettlementById(id: string, executor?: DbOrTx): Promise<CasheaSettlement | null>`
    - `insertCasheaSettlement(values: NewCasheaSettlement, executor?: DbOrTx): Promise<CasheaSettlement>`
    - `markCasheaTranchesSettled(trancheIds: string[], settlementId: string, settledAt: string, executor: DbOrTx): Promise<void>`
    - `voidCasheaSettlementRow(id: string, meta: { voidedAt: string; voidedById: string; voidReason: string }, executor: DbOrTx): Promise<CasheaSettlement | null>` (`WHERE voided_at IS NULL`)
    - `revertTranchesForVoidedSettlement(settlementId: string, now: string, executor: DbOrTx): Promise<string[]>` (devuelve `casheaOrderId[]` únicos afectados).
  - `src/lib/server/db/queries/cashea/ordersList.ts`:
    - `CasheaOrderListItem` & `listCasheaOrdersPage(filters: ListCasheaOrdersInput, executor?: DbOrTx): Promise<{ orders: CasheaOrderListItem[]; total: number; page: number; perPage: number; totalPages: number }>`.

- [ ] **Step 1: Escribir tests fallidos en `cashea.spec.ts` y `display-utils.spec.ts`**

En `src/lib/schemas/cashea.spec.ts`:
- `SettleCasheaBatchSchema`: acepta liquidación solo en USD (`receivedAmountVes: null, settlementExchangeRate: null`); rechaza VES sin tasa o tasa sin VES; exige `adjustmentNotes` cuando `manualAdjustmentUsd = -12.5`; rechaza `actualReceivedUsd <= 0` o `cycleStartDate` inválido.
- `VoidCasheaSettlementSchema`: exige `voidReason` >= 3 caracteres.
En `src/lib/components/history/display-utils.spec.ts`: verificar etiquetas en español para `techServiceBaseUsd`, `techServiceIvaUsd`, `techServiceIslrRetainedUsd`, `settledById`, `isHistoricalBackfill` en `cashea_settlement`.

- [ ] **Step 2: Correr tests para verificar fallo**

Run: `pnpm vitest run --project=server src/lib/schemas/cashea.spec.ts src/lib/components/history/display-utils.spec.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar los schemas, `queries/cashea/batches.ts`, `queries/cashea/ordersList.ts` y etiquetas de historial**

1. Agregar los 4 schemas y tipos inferidos en `src/lib/schemas/cashea.ts` (`<= 230` líneas).
2. Implementar `src/lib/server/db/queries/cashea/batches.ts` (`<= 285` líneas), asegurando que tanto `getCasheaWeeklyBatches` (para ciclos `PROJECTED`) como `getCasheaReceivableSummary` agrupen por `cycle_start_date` y usen `computeCasheaBatchTotals` por ciclo.
3. Implementar `src/lib/server/db/queries/cashea/ordersList.ts` (`<= 220` líneas) con escape de `%`/`_` en búsqueda `ILIKE` sobre cliente (nombre/apellido/cédula), `#orderNumber` y `casheaReference`.
4. Completar las 5 etiquetas faltantes de `cashea_settlement` en `src/lib/components/history/display-utils.ts`.

- [ ] **Step 4: Verificar tests, tipos y tamaño de archivos**

Run: `pnpm vitest run --project=server src/lib/schemas/cashea.spec.ts src/lib/components/history/display-utils.spec.ts && pnpm check && bash scripts/check-file-size.sh`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/schemas/cashea.ts src/lib/schemas/cashea.spec.ts src/lib/server/db/queries/cashea/batches.ts src/lib/server/db/queries/cashea/ordersList.ts src/lib/components/history/display-utils.ts src/lib/components/history/display-utils.spec.ts
git commit -m "feat(cashea): add weekly batch, receivable summary, and order list schemas and queries"
```

---

### Task 2: Core Transaccional `settlementsCore.ts` (+ Specs Unit e Int) y Endpoints `batches.remote.ts`

**Files:**
- Create: `src/lib/server/cashea/settlementsCore.ts`
- Test: `src/lib/server/cashea/settlementsCore.spec.ts`
- Create: `src/lib/server/cashea/settlementsCore.int.spec.ts`
- Create: `src/lib/remote/cashea/batches.remote.ts`

**Interfaces:**
- Consumes: `SettleCasheaBatchInput`, `VoidCasheaSettlementInput`, `ListCasheaBatchesInput`, `ListCasheaOrdersInput` (`Task 1`), `queries/cashea/batches.ts` & `ordersList.ts` (`Task 1`), `recomputeCasheaOrderSettlementStatus` (`src/lib/server/db/queries/cashea/orders.ts` from PR 2), `computeCasheaBatchTotals`, `isoWeekday`, `ActionContext`, `isAdminRole`, `auditService`.
- Produces:
  - `src/lib/server/cashea/settlementsCore.ts`:
    ```ts
    export type SettleCasheaBatchResult =
    	| { success: true; settlement: CasheaSettlement }
    	| { success: false; error: string };
    export async function settleCasheaBatchCore(
    	data: SettleCasheaBatchInput,
    	ctx: ActionContext
    ): Promise<SettleCasheaBatchResult>;
    export async function voidCasheaSettlementCore(
    	data: VoidCasheaSettlementInput,
    	ctx: ActionContext
    ): Promise<SettleCasheaBatchResult>;
    export async function updateCasheaSettlementMetadataCore(
    	data: UpdateCasheaSettlementMetadataInput,
    	ctx: ActionContext
    ): Promise<SettleCasheaBatchResult>; // DT26: buildChangedFields(existing, data, { emptyToNull: ['notes'] }); sin cambios ⇒ devuelve existing sin UPDATE ni audit; anulado ⇒ 'No se puede editar un lote anulado'
    ```
  - `src/lib/remote/cashea/batches.remote.ts`:
    - `listCasheaWeeklyBatches = query(ListCasheaBatchesSchema, ...)` (`requireAdmin()`)
    - `getCasheaReceivablesQuery = query(..., ...)` (`requireAdmin()`)
    - `listCasheaOrders = query(ListCasheaOrdersSchema, ...)` (`requireAdmin()`)
    - `settleCasheaBatchCommand = command(SettleCasheaBatchSchema, ...)` (`requireAdmin()`)
    - `voidCasheaSettlementCommand = command(VoidCasheaSettlementSchema, ...)` (`requireAdmin()`)
    - `updateCasheaSettlementMetadataCommand = command(UpdateCasheaSettlementMetadataSchema, ...)` (`requireAdmin()`)

- [ ] **Step 1: Escribir tests unitarios fallidos en `settlementsCore.spec.ts`**

Cubrir:
1. Bloqueo de permisos para usuarios no `ADMIN`/`MANAGER` (`!isAdminRole(ctx.role)`).
2. Rechazo si `isoWeekday(data.cycleStartDate) !== 1` (`"La fecha de inicio del ciclo debe ser lunes"`).
3. Rechazo cuando algún `trancheId` no está `PENDING` o no pertenece al ciclo tras adquirir `lockCasheaBatchCycle` (`'Algunos tramos cambiaron de estado. Recarga el lote e intenta de nuevo.'`); un tramo `PENDING` del ciclo que **no** viene en `trancheIds` queda intacto.
3b. `updateCasheaSettlementMetadataCore`: completa VES + tasa + referencia en un lote activo sin tocar montos USD/tramos; sin cambios ⇒ sin `UPDATE` ni audit; lote anulado ⇒ error.
4. Cálculo exacto con `computeCasheaBatchTotals` (`SUMPRODUCT` en 2 tramos de `$33.35` al `4%` → `factoringTotalUsd: 2.67`), persistencia de `paidAt = `${data.paidDate}T12:00:00-04:00``, actualización de cada orden afectada vía `recomputeCasheaOrderSettlementStatus`, y `auditService.logCreate('cashea_settlement', ...)` post-tx.
5. `voidCasheaSettlementCore`: rechazo si no existe o ya estaba anulado (`"Este lote ya fue anulado"`), reversión de tramos a `PENDING`, recálculo de órdenes afectadas y `auditService.logUpdate('cashea_settlement', ..., { ...ctx, reason: data.voidReason })` post-tx.

- [ ] **Step 2: Correr `settlementsCore.spec.ts` para verificar fallo**

Run: `pnpm vitest run --project=server src/lib/server/cashea/settlementsCore.spec.ts`
Expected: FAIL (`settlementsCore.ts` no existe).

- [ ] **Step 3: Implementar `settlementsCore.ts`, `settlementsCore.int.spec.ts` y `batches.remote.ts`**

1. Implementar `src/lib/server/cashea/settlementsCore.ts` (`<= 230` líneas).
2. Crear `src/lib/server/cashea/settlementsCore.int.spec.ts` verificando sobre PostgreSQL real: conciliación de un ciclo con órdenes de 3 y 6 cuotas (`OPEN → SETTLED` y `OPEN → PARTIALLY_SETTLED`), anulación del lote (`SETTLED → OPEN`, tramos vuelven a `PENDING`), preservación de `CANCELLED` si una venta se canceló después del lote, y re-conciliación limpia del mismo ciclo con nuevo `settlementNumber`.
3. Implementar `src/lib/remote/cashea/batches.remote.ts` (`<= 75` líneas) con `requireAdmin()` y `getActionContext(user)`.

- [ ] **Step 4: Verificar tests unitarios, tipos y tamaño de archivos**

Run: `pnpm vitest run --project=server src/lib/server/cashea/settlementsCore.spec.ts && pnpm check && bash scripts/check-file-size.sh`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/cashea/settlementsCore.ts src/lib/server/cashea/settlementsCore.spec.ts src/lib/server/cashea/settlementsCore.int.spec.ts src/lib/remote/cashea/batches.remote.ts
git commit -m "feat(cashea): implement transactional batch settlement, voiding, and remotes"
```

---

### Task 3: Formulario Puro y Modal «Conciliar Lote» (`SettleCasheaBatchModal`)

**Files:**
- Create: `src/lib/components/cashea/batches/settleCasheaBatchForm.ts`
- Test: `src/lib/components/cashea/batches/settleCasheaBatchForm.spec.ts`
- Create: `src/lib/components/cashea/batches/SettleCasheaBatchModal.svelte`

**Interfaces:**
- Consumes: `CasheaWeeklyBatchView` (`Task 1`), `SettleCasheaBatchInput` (`Task 1`), `computeCasheaBatchTotals` & `r2` (`PR 1`), `PaymentMethod` (`$lib/shared/enums/paymentMethods`), `TriggerTooltip` (`$lib/components/ui/TriggerTooltip.svelte`).
- Produces:
  - `src/lib/components/cashea/batches/settleCasheaBatchForm.ts`:
    - `SettleCasheaBatchDraft` (usa `number | string | null` para `<input type="number" bind:value>` igual que `casheaPlanForm.ts`), `createInitialSettleBatchDraft(batch, todayCaracasIso)`, `computeSettleBatchPreview(batch, draft)` (devuelve `adjustedExpectedNetUsd`, `roundingAdjustmentUsd`, `casheaCommissionsNetUsd`, `impliedRateVesPerUsd` y alerta `hasUnusualDiscrepancy` cuando `Math.abs(roundingAdjustmentUsd) > 0.05`), `getSettleBatchMissingItems(draft)` y `toSettleCasheaBatchPayload(batch, draft)`.
  - `SettleCasheaBatchModal.svelte`: modal accesible (`Escape` cierra, header navy con `CasheaIsotipo` y botón cerrar D12, `TriggerTooltip` en botón submit con `aria-disabled`).

- [ ] **Step 1: Escribir tests fallidos en `settleCasheaBatchForm.spec.ts`**

Probar:
- Inicialización del draft con `selectedTrancheIds = batch.tranches.map(t => t.id)` (todos pre-marcados), recálculo en vivo de `computeCasheaBatchTotals` solo sobre los tramos marcados, y error `'Seleccione al menos un tramo'` si se desmarcan todos.
- Inicialización del draft con `actualReceivedUsd = batch.expectedNetUsd`, `bankName = 'BNC'`, `paymentMethod = TRANSFERENCIA_BS`, `paidDate = todayCaracasIso` y campos VES vacíos (`null`).
- Cálculo en vivo de `roundingAdjustmentUsd` (`+$0.01`, `-$0.01`, `$0.00`) y activación de `hasUnusualDiscrepancy` cuando `|roundingAdjustmentUsd| > $0.05` sin ajuste manual.
- Co-validación de `receivedAmountVes` + `settlementExchangeRate` (botón rápida sugerencia `"Calcular tasa = Bs / USD"` cuando ambos montos están presentes) y exigencia de `adjustmentNotes` si `manualAdjustmentUsd !== 0`.
- Compatibilidad con `number | null` de `<input type="number" bind:value>` en Svelte 5 sin `.trim()` sobre números.

- [ ] **Step 2: Correr `settleCasheaBatchForm.spec.ts` para verificar fallo**

Run: `pnpm vitest run --project=server src/lib/components/cashea/batches/settleCasheaBatchForm.spec.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar `settleCasheaBatchForm.ts` y `SettleCasheaBatchModal.svelte`**

Implementar `settleCasheaBatchForm.ts` (`<= 200` líneas) y `SettleCasheaBatchModal.svelte` (`<= 285` líneas) llamando a `settleCasheaBatchCommand`, mostrando el resumen del lote (Bruto, Serv. Tec. + IVA - ISLR, Factoring `SUMPRODUCT`, Neto Esperado, Ajuste Manual opcional, Diferencia de Redondeo coloreada y aviso ámbar si supera `±$0.05`).

- [ ] **Step 4: Verificar tests, lint, `pnpm check` y tamaño de archivos**

Run: `pnpm vitest run --project=server src/lib/components/cashea/batches/settleCasheaBatchForm.spec.ts && pnpm check && bash scripts/check-file-size.sh`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/components/cashea/batches/settleCasheaBatchForm.ts src/lib/components/cashea/batches/settleCasheaBatchForm.spec.ts src/lib/components/cashea/batches/SettleCasheaBatchModal.svelte
git commit -m "feat(cashea): add weekly batch reconciliation form logic and modal"
```

---

### Task 4: Página Principal `/cashea` (Lotes Semanales, Detalle/Anulación y Órdenes Cashea) + Docs

**Files:**
- Create: `src/lib/components/cashea/batches/CasheaBatchList.svelte`
- Create: `src/lib/components/cashea/batches/CasheaBatchDetailDrawer.svelte`
- Create: `src/lib/components/cashea/batches/CasheaOrdersTable.svelte`
- Modify: `src/routes/(app)/cashea/+page.server.ts`
- Create: `src/routes/(app)/cashea/+page.svelte`
- Modify: `src/routes/(app)/cashea/plans/+page.svelte`
- Modify: `docs/agents/cashea.md`
- Modify: `docs/agents/history.md`

**Interfaces:**
- Consumes: `getCasheaWeeklyBatches`, `getCasheaReceivableSummary`, `listCasheaOrdersPage`, `getCasheaPlans`, `batches.remote.ts`, `SettleCasheaBatchModal`, `ConfirmModal`, `SegmentedToggle`, `ChangeHistoryModal`, `SlideOver`.
- Produces:
  - `/cashea` (`ADMIN` y `MANAGER`):
    - KPI cards superiores desde `CasheaReceivableSummary` (Bruto pendiente Cashea, Neto esperado a recibir, Próximo corte/martes de pago, Lotes pendientes de conciliar).
    - `SegmentedToggle` entre `Lotes Semanales` y `Órdenes Cashea` (sincronizado con `?tab=batches|orders`) + botón en header `Planes y Campañas` → `resolve('/cashea/plans')`.
    - `CasheaBatchList.svelte`: filtros `Todos / Pendientes / Conciliados` + toggle `Mostrar anulados`, filas con ciclo Lunes–Domingo, fecha estimada/real de pago, cant. tramos, Bruto, Serv. Tec. neto, Factoring, Neto esperado vs Recibido real (`±$0.01`), acciones `Ver tramos`, `Conciliar lote` (en `PROJECTED`), `Historial` (`ChangeHistoryModal` con `entityType="cashea_settlement"`) y `Anular` (`ConfirmModal` rojo con motivo obligatorio 3–500 chars).
    - `CasheaBatchDetailDrawer.svelte`: `SlideOver` con la lista completa de tramos del lote, cliente, link a `/sales/[saleId]`, Tramo `1/N`, monto bruto y comisión estimada; en lotes `SETTLED` incluye el botón **«Completar datos BNC»** (formulario inline de referencia, Bs, tasa y notas → `updateCasheaSettlementMetadataCommand`), con aviso ámbar «Faltan datos en Bs» cuando `receivedAmountVes === null`.
    - `CasheaOrdersTable.svelte`: búsqueda + filtro por estado/plan, paginación y link directo a `/sales/[saleId]` + `ChangeHistoryModal` (`entityType="cashea_order"`).

- [ ] **Step 1: Implementar componentes `CasheaBatchList`, `CasheaBatchDetailDrawer`, `CasheaOrdersTable` y rutas `/cashea` + back-link en `/cashea/plans`**

Mantener cada componente `<= 285` líneas, sin `title` nativos, usando `formatPrice` / `formatCurrency` / `formatDate` directo desde `$lib/utils/format` y `resolve(...)` desde `$app/paths`.

- [ ] **Step 2: Sincronizar `docs/agents/cashea.md` y `docs/agents/history.md`**

Documentar los nuevos remotes de `batches.remote.ts`, el lock `lockCasheaBatchCycle`, la regla `paidAt` a mediodía Caracas (`12:00:00-04:00`), la máquina de estados al conciliar/anular y `getCasheaReceivableSummary`.

- [ ] **Step 3: Ejecutar todos los gates de verificación de PR 3**

Run: `pnpm lint && pnpm check && pnpm test:unit && bash scripts/check-file-size.sh && pnpm agents:coverage && pnpm agents:docs && node scripts/check-agents-docs.mjs origin/main`
Expected: PASS (`0 errors`, `0 warnings`, todos los archivos nuevos `< 300` líneas).

- [ ] **Step 4: Commit**

```bash
git add src/lib/components/cashea/batches/CasheaBatchList.svelte src/lib/components/cashea/batches/CasheaBatchDetailDrawer.svelte src/lib/components/cashea/batches/CasheaOrdersTable.svelte src/routes/\(app\)/cashea/+page.server.ts src/routes/\(app\)/cashea/+page.svelte src/routes/\(app\)/cashea/plans/+page.svelte docs/agents/cashea.md docs/agents/history.md
git commit -m "feat(cashea): launch /cashea weekly batches, settlement drawer, voiding, and orders view"
```
