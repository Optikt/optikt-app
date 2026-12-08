---
plan name: cashea-pr2-sales-flow
plan description: Flujo completo de ventas y presupuestos con Cashea, saldo real del cliente en tienda, cuentas por cobrar, recibos (tickera y PDF) y limpieza de isCasheaPayment
plan status: active
---

# Cashea PR 2 (Ventas, Presupuestos, CxC y Recibos) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Integrar el financiamiento Cashea de punta a punta en creación/edición/cancelación de ventas, conversión de presupuestos, saldo exigible al cliente en tienda (`/sales`, `/receivables`, `/dashboard`, perfil de cliente) e impresión de recibos (tickera 80mm y PDF media carta), eliminando la necesidad de cargar pagos ficticios al 100% y corrigiendo el auto-flag `is_cashea_payment`.

**Architecture:** Toda la persistencia y sincronización transaccional de `cashea_orders` + `cashea_tranches` + `sales.cashea_financed_amount_usd` se encapsula en `src/lib/server/db/queries/cashea/orders.ts` y `src/lib/server/cashea/ordersCore.ts` (DT9), invocada dentro de la misma `db.transaction(tx)` de `createSaleCore`, `updateSaleCore`, `cancelSaleCore` y `convertQuoteToSaleCore`. El saldo exigible al cliente se unifica en `src/lib/shared/saleBalance.ts` (`max(0, total - paidAmountBcvUsd - casheaFinancedAmountUsd)`) y en las 7 expresiones SQL de saldo, mientras que un selector reutilizable (`CasheaFinancingForm.svelte` + `casheaSaleDraft.ts`) alimenta Wizard Step 3, Conversión de Presupuesto y Edición de Venta sin superar el límite CI de 520 líneas.

**Tech Stack:** SvelteKit (Svelte 5 runes), Drizzle ORM (PostgreSQL 16 + Testcontainers), Zod 4, Tailwind CSS 4, `@lucide/svelte`, Vitest.

**Spec:** `docs/specs/cashea-architecture.md` (§1.1–§1.4, §3, §4)

## Global Constraints

- **No Barrels (`AGENTS.md`):** Prohibido crear `index.ts` nuevos o importar desde rutas barrel (`$lib/utils`, `$lib/server/audit`, `$lib/components/ui`, etc.) en código nuevo o líneas tocadas; importar directo del módulo definitorio (`$lib/utils/format`, `$lib/server/audit/auditService`, etc.).
- **Gate bloqueante de tamaño de archivo (`scripts/check-file-size.sh`, fail `> 520`, warn `> 300`):** Seis archivos tocados están al borde de 520 líneas: `src/lib/schemas/sales.ts` (`519`), `src/routes/(app)/sales/[id]/+page.svelte` (`516`), `src/lib/server/sales/updateSale.ts` (`513`), `src/lib/components/sales/EditSaleModal.svelte` (`511`), `src/lib/components/sales/editSaleDraft.ts` (`498`) y `src/routes/(app)/receivables/+page.svelte` (`495`). **Obligatorio** delegar lógica y subcomponentes Cashea en `src/lib/schemas/cashea.ts`, `src/lib/server/cashea/ordersCore.ts` y `src/lib/components/cashea/sales/*`, verificando `bash scripts/check-file-size.sh` en cada tarea.
- **Zona horaria de negocio (`America/Caracas`):** `orderDate` de `cashea_orders` se extrae siempre con `toCaracasISODate(saleCreatedAt)` desde `src/lib/dates.ts` (único módulo autorizado a usar `date-fns`).
- **Invariantes financieros y de BD (`docs/specs/cashea-architecture.md` §1.1–§1.4):**
  - `financedAmountUsd = r2(orderTotalUsd - initialAmountUsd) >= 1.00` (garantiza `cashea_tranches.gross_amount_usd > 0` incluso en 9 cuotas).
  - `sale_payments` solo registra pagos físicos en tienda (contado + inicial Cashea) con `is_cashea_payment = false`.
  - `uq_cashea_orders_sale_id` es `UNIQUE(sale_id)` estricto (`1:1`): desactivar Cashea (`true → false`) en una edición sin tramos `SETTLED` debe **eliminar** la fila de `cashea_orders` (`ON DELETE CASCADE` borra tramos `PENDING`) y poner `sales.cashea_financed_amount_usd = 0`.
  - Prohibido ejecutar `pnpm db:migrate` o `pnpm db:push` automáticamente durante tests/tareas; no hay cambios de esquema SQL en PR 2 (usa las tablas de `0056`).
- **Tooltips (`AGENTS.md`):** Prohibido `title` nativo y prohibido `disabled` nativo en triggers de `TriggerTooltip` (usar `aria-disabled` + guard en handler + `type="submit"` después de `{...props}`).
- **Cobertura Sonar (`vite.config.ts`) y Docs de Dominio (`scripts/check-agents-docs.mjs`):** Agregar `'src/lib/components/cashea/**/*.ts'` a `test.coverage.include` en `vite.config.ts` y sincronizar `docs/agents/{cashea,sales,quotes,receivables,payments,printing,dashboard,customers}.md`.

## Cross-PR Contracts

- **Consumes from PR 1:** `casheaPlans`, `casheaOrders`, `casheaTranches` (`src/lib/server/db/schema/cashea.ts`), `sales.casheaFinancedAmountUsd`, `computeCasheaOrderBreakdown` & `r2` (`src/lib/shared/casheaCalculations.ts`), `getCasheaPlans`, `findCasheaPlanById`, `findCurrentDefaultCasheaPlan` (`src/lib/server/db/queries/cashea/plans.ts`), `toCaracasISODate` (`src/lib/dates.ts`).
- **Produces for PR 3 & PR 4:**
  - `src/lib/shared/saleBalance.ts`: `SaleBalanceSource` con `casheaFinancedAmountUsd?: number`, `saleCustomerTarget(sale)`, `saleBalance(sale)`, `saleHasBalance(sale)`, `saleIsPaid(sale)`, `salePaymentPercent(sale)` (consumido por PR 4 en `/reports/sales`).
  - `src/lib/server/db/queries/cashea/orders.ts`: `CasheaOrderWithTranches`, `findCasheaOrderBySaleId`, `findCasheaOrderById`, `recomputeCasheaOrderSettlementStatus(orderId, now, executor?)` (consumido directamente por `settlementsCore.ts` en **PR 3** al conciliar o anular lotes).

## Review Focus

1. **Toggle `isCashea` `true → false → true` en `updateSaleCore` contra `UNIQUE(sale_id)`:** Si una venta nace con Cashea, se edita desmarcando Cashea y luego se vuelve a editar activando Cashea, no debe lanzar `23505` en `uq_cashea_orders_sale_id` (al pasar a `false` sin tramos `SETTLED` se elimina `cashea_orders` y `sales.cashea_financed_amount_usd = 0`; cubierto en Task 3).
2. **Protección de lotes históricos cerrados al editar o cancelar una venta con `>= 1` tramo `SETTLED`:** `updateSaleCore` debe rechazar cambios a `isCashea`, `total`, `planId`, `installmentsCount`, `initialAmountUsd` o día Caracas (`orderDate`), pero permitir editar `notes`, `customerId`, `groups`, `prescription` o `casheaReference`; `cancelSaleCore` debe cancelar solo los tramos `PENDING`, dejar intactos los tramos `SETTLED` y poner `sales.cashea_financed_amount_usd = 0` (cubierto en Task 3).
3. **Preservación de tasas snapshot históricas al editar una orden Cashea sin cambiar de plan:** Si el operador cambia el descuento o un ítem de una venta Cashea abierta manteniendo el mismo `planId`, `syncCasheaOrderOnSaleUpdate` debe recalcular con las tasas `existingOrder.snapshot*` congeladas al crear la orden (incluso si el plan luego cambió de tasa o pasó a `isActive = false`), y solo leer tasas nuevas de `cashea_plans` si `planId` cambió explícitamente (cubierto en Task 3).
4. **Reapertura de estado en `voidSalePaymentCore` y prompt de estado en `/sales/[id]`:** En una venta Cashea de `$100` con `$40` inicial y `$60` financiados, pagar los `$40` en tienda deja `saleIsPaid(sale) === true` (dispara modal de avance de estado y saca la venta de `/receivables` y `BalanceCard` en `/dashboard`); anular un pago de `$10` deja `remainingStoreDebt = $10 > 0.01` y reabre `COMPLETED → PENDING` / `READY → IN_PROGRESS` (cubierto en Tasks 1 y 3).
6. **Sobrepago en tienda al editar o cobrar una venta Cashea:** Venta `$100` con `$40` inicial ya cobrada y `$60` financiados: editarla subiendo el financiado a `$70` (`$30` inicial) debe rechazarse porque `paidAmountBcvUsd + nextCasheaFinancedAmountUsd = $110 > total + 0.01`; y registrar un pago en tienda de `$50` cuando `saleBalance = $40` debe rechazarse en servidor (`addSalePaymentCore`) porque ese excedente lo cobraría también Cashea (doble cobro). Ventas **no** Cashea conservan el comportamiento actual (solo aviso «Excedente» en UI, sin bloqueo en servidor) (cubierto en Tasks 1 y 3).
7. **Financiado aprobado fijo al editar ítems de una venta Cashea existente:** Venta `$100` (`$40` inicial + `$60` aprobados en el QR de Cashea) a la que se agrega un tratamiento de `+$15` (`total = $115`): el draft de edición mantiene `financedAmountUsd = $60` y sube la inicial en tienda a `$55`, salvo que el operador edite explícitamente inicial/plan/cuotas; si el nuevo total queda por debajo del financiado anclado (`total - $60 < 0`) el draft lo reporta como error en vez de recalcular en silencio (cubierto en Task 4).
5. **Tickera y PDF antes vs después de cobrar la inicial en tienda:** Si se imprime una venta Cashea de `$100` (`$40` inicial + `$60` Cashea) cuando el cliente apenas abonó `$10` en tienda, la tickera debe reportar `Cashea = $60 × tasa` (no `$90 × tasa`) y el PDF media carta debe mostrar `Financiado Cashea: $60,00` y `Monto pendiente: $30,00`; cuando ya pagó los `$40`, el PDF no muestra monto pendiente y la tickera cuadra `Σ payments === totalBs` exacto (cubierto en Task 5).

## File Map

- **Saldo del cliente, SQL y limpieza de `isCasheaPayment` (Task 1):**
  - Modify: `src/lib/shared/saleBalance.ts` & `src/lib/shared/saleBalance.spec.ts`
  - Modify: `src/lib/server/db/queries/sales/shared.ts` & `src/lib/server/db/queries/sales/reads.ts` (+ `list.int.spec.ts`)
  - Modify: `src/lib/server/db/queries/receivables.ts` (+ Create `src/lib/server/db/queries/receivables.int.spec.ts`) & `src/routes/(app)/receivables/+page.svelte`
  - Modify: `src/lib/server/db/queries/dashboard.ts`
  - Modify: `src/lib/shared/quotes/convertedSale.ts`, `src/lib/server/db/queries/customerHistory.ts`, `src/lib/components/customers/CustomerSalesHistory.svelte`
  - Modify: `src/lib/components/sales/SaleBalanceCell.svelte`
  - Modify: `src/lib/components/sales/payments/salePaymentSubmit.ts` (+ Create `salePaymentSubmit.spec.ts`), `src/lib/components/sales/payments/PaymentRailSection.svelte`, `src/lib/server/sales/addSalePayment.ts`
- **Queries, Schemas y Core Transaccional de Órdenes Cashea (Tasks 2 & 3):**
  - Modify: `src/lib/schemas/cashea.ts` (+ `cashea.spec.ts`), `src/lib/schemas/sales.ts` (+ `sales.spec.ts`), `src/lib/schemas/quotes.ts` (+ `quotes.spec.ts`)
  - Create: `src/lib/server/db/queries/cashea/orders.ts`
  - Create: `src/lib/server/cashea/ordersCore.ts` (+ `ordersCore.spec.ts` & `ordersCore.int.spec.ts`)
  - Modify: `src/lib/server/sales/createSale.ts`, `src/lib/server/sales/updateSale.ts`, `src/lib/server/sales/cancelSale.ts`, `src/lib/server/sales/voidSalePayment.ts`
  - Modify: `src/lib/server/quotes/convertQuoteToSale.ts` (+ `convertQuoteToSale.int.spec.ts`)
  - Modify: `src/lib/utils/saleDetail.ts` (+ `saleDetail.spec.ts`)
- **UI de Ventas, Conversión de Presupuesto y Detalle (Task 4):**
  - Modify: `vite.config.ts` (`coverage.include` → `'src/lib/components/cashea/**/*.ts'`)
  - Create: `src/lib/components/cashea/sales/casheaSaleDraft.ts` (+ `casheaSaleDraft.spec.ts`)
  - Create: `src/lib/components/cashea/sales/CasheaFinancingForm.svelte`
  - Create: `src/lib/components/cashea/sales/SaleCasheaDetailCard.svelte`
  - Modify: `src/routes/(app)/sales/new/+page.server.ts`, `src/routes/(app)/sales/new/+page.svelte`, `src/lib/components/sales/NewSaleForm.svelte`, `src/lib/components/sales/SaleStep3Summary.svelte`
  - Modify: `src/routes/(app)/quotes/[id]/+page.server.ts`, `src/routes/(app)/quotes/[id]/+page.svelte`, `src/lib/components/quotes/convert/QuoteConvertModal.svelte`
  - Modify: `src/routes/(app)/sales/[id]/+page.server.ts`, `src/routes/(app)/sales/[id]/+page.svelte`, `src/lib/components/sales/detail/SaleDetailHero.svelte`, `src/lib/components/sales/detail/SalePaymentsHistoryDrawer.svelte`
  - Modify: `src/lib/components/sales/EditSaleModal.svelte`, `src/lib/components/sales/editSale/EditSaleModalHeader.svelte`, `src/lib/components/sales/editSale/submitEditSale.ts` (+ `submitEditSale.spec.ts`)
- **Impresión Tickera & PDF Media Carta + Docs de Dominio (Task 5):**
  - Modify: `src/lib/shared/tickera.ts` (+ `tickera.spec.ts`) & `src/lib/remote/printing.remote.ts`
  - Modify: `src/routes/(print)/print/sale/[id]/+page.server.ts`, `src/routes/(print)/print/sale/[id]/+page.svelte`, `src/lib/components/sales/print/receiptData.ts` (+ Create `receiptData.spec.ts`), `src/lib/components/sales/print/ReceiptSummaryGrid.svelte`
  - Modify: `docs/agents/{cashea,sales,quotes,receivables,payments,printing,dashboard,customers}.md`

---

### Task 1: Saldo Exigible al Cliente (`saleBalance`), 7 Expresiones SQL y Limpieza de `isCasheaPayment`

**Files:**
- Modify: `src/lib/shared/saleBalance.ts`
- Test: `src/lib/shared/saleBalance.spec.ts`
- Modify: `src/lib/server/db/queries/sales/shared.ts`
- Modify: `src/lib/server/db/queries/sales/reads.ts`
- Test: `src/lib/server/db/queries/sales/list.int.spec.ts`
- Modify: `src/lib/server/db/queries/receivables.ts`
- Create: `src/lib/server/db/queries/receivables.int.spec.ts`
- Modify: `src/routes/(app)/receivables/+page.svelte`
- Modify: `src/lib/server/db/queries/dashboard.ts`
- Modify: `src/lib/shared/quotes/convertedSale.ts`
- Modify: `src/lib/server/db/queries/customerHistory.ts`
- Modify: `src/lib/components/customers/CustomerSalesHistory.svelte`
- Modify: `src/lib/components/sales/SaleBalanceCell.svelte`
- Modify: `src/lib/components/sales/payments/salePaymentSubmit.ts`
- Create: `src/lib/components/sales/payments/salePaymentSubmit.spec.ts`
- Modify: `src/lib/components/sales/payments/PaymentRailSection.svelte`
- Modify: `src/lib/server/sales/addSalePayment.ts`

**Interfaces:**
- Consumes: `sales.casheaFinancedAmountUsd` (`doublePrecision NOT NULL DEFAULT 0` from PR 1).
- Produces:
  - `src/lib/shared/saleBalance.ts`:
    ```ts
    export interface SaleBalanceSource {
    	total: number;
    	paidAmountBcvUsd: number;
    	casheaFinancedAmountUsd?: number;
    	status: string;
    }
    export function saleCustomerTarget(sale: SaleBalanceSource): number; // max(0, total - (casheaFinancedAmountUsd ?? 0))
    export function saleBalance(sale: SaleBalanceSource): number; // CANCELLED ? 0 : max(0, total - paidAmountBcvUsd - (casheaFinancedAmountUsd ?? 0))
    export function saleHasBalance(sale: SaleBalanceSource): boolean;
    export function saleIsPaid(sale: SaleBalanceSource): boolean;
    export function salePaymentPercent(sale: SaleBalanceSource): number; // CANCELLED ? 0 : target <= SALE_PAID_EPSILON ? 100 : min(100, max(0, round((paidAmountBcvUsd / target) * 100)))
    ```
  - `ReceivableRow` (`src/lib/server/db/queries/receivables.ts`): incluye `casheaFinancedAmountUsd: number`.
  - `ConvertedSaleInfo` (`src/lib/shared/quotes/convertedSale.ts`) & `HistorySale` (`src/lib/server/db/queries/customerHistory.ts`): incluyen `casheaFinancedAmountUsd: number`.

- [ ] **Step 1: Escribir los tests fallidos en `saleBalance.spec.ts` y `salePaymentSubmit.spec.ts`**

En `src/lib/shared/saleBalance.spec.ts`, agregar casos Cashea:
- Venta `$100`, `casheaFinancedAmountUsd: 60`, `paidAmountBcvUsd: 0` → `saleCustomerTarget = 40`, `saleBalance = 40`, `saleIsPaid = false`, `salePaymentPercent = 0`.
- Misma venta con `paidAmountBcvUsd: 20` → `saleBalance = 20`, `salePaymentPercent = 50`.
- Misma venta con `paidAmountBcvUsd: 40` → `saleBalance = 0`, `saleIsPaid = true`, `saleHasBalance = false`, `salePaymentPercent = 100`.
- Venta Nivel 6 (`total: 100`, `casheaFinancedAmountUsd: 100`, `paidAmountBcvUsd: 0`) → `saleBalance = 0`, `saleIsPaid = true`, `salePaymentPercent = 100`.
En `src/lib/components/sales/payments/salePaymentSubmit.spec.ts`, verificar que `buildSalePaymentSubmission({ ..., isCasheaSale: true })` produce `isCasheaPayment: false`.

- [ ] **Step 2: Correr tests unitarios para verificar que fallan**

Run: `pnpm vitest run --project=server src/lib/shared/saleBalance.spec.ts src/lib/components/sales/payments/salePaymentSubmit.spec.ts`
Expected: FAIL (`saleBalance` ignora `casheaFinancedAmountUsd` y `salePaymentSubmit` devuelve `isCasheaPayment: true`).

- [ ] **Step 3: Implementar `saleBalance.ts`, las 7 expresiones SQL de saldo y la limpieza de `isCasheaPayment`**

1. Implementar las fórmulas en `src/lib/shared/saleBalance.ts`.
2. Actualizar las **7 expresiones SQL** para restar `${sales.casheaFinancedAmountUsd}`:
   - `src/lib/server/db/queries/sales/shared.ts` (`buildSaleConditions` → `balanceOnly`).
   - `src/lib/server/db/queries/sales/reads.ts` (`saleOrderExpression('balance')`, `getSalesStats.receivableCount`, `getSalesStats.receivableAmount`, `sumSalesForSelection.balanceUsd`, y agregar `casheaFinancedAmountUsd` en `findConvertedSaleSummaryById`).
   - `src/lib/server/db/queries/receivables.ts` (`WHERE`, `SELECT`, `ORDER BY` y `balance` en JS).
   - `src/lib/server/db/queries/dashboard.ts` (`pendingPayments` `amount` y `WHERE`).
3. Actualizar `src/routes/(app)/receivables/+page.svelte` (`handlePaymentAdded` usando `row.casheaFinancedAmountUsd`, manteniendo el archivo `<= 505` líneas), `src/lib/shared/quotes/convertedSale.ts`, `src/lib/server/db/queries/customerHistory.ts`, `src/lib/components/customers/CustomerSalesHistory.svelte` (usar `saleBalance`) y `src/lib/components/sales/SaleBalanceCell.svelte` (mostrar tooltip/subtítulo claro `Tienda $X · Cashea $Y` cuando `casheaFinancedAmountUsd > 0`).
4. En `src/lib/components/sales/payments/salePaymentSubmit.ts` y `src/lib/server/sales/addSalePayment.ts`, fijar `isCasheaPayment: false`; en `src/lib/components/sales/payments/PaymentRailSection.svelte`, eliminar el `<CasheaCheckbox label="Pago con Cashea" ... />` bloqueado.
   - **Guard de sobrepago Cashea en `addSalePaymentCore`:** si `sale.casheaFinancedAmountUsd > 0` y `data.usdBcvAmount > saleBalance(sale) + SALE_PAID_EPSILON`, devolver `{ success: false, error: 'El pago supera la inicial pendiente en tienda (USD X,XX). El resto lo paga Cashea.' }` (con `formatPrice` del saldo). Ventas sin Cashea mantienen el comportamiento actual (sin bloqueo). Cubrir ambos casos en `src/lib/server/sales/addSalePayment.int.spec.ts`.
5. Agregar casos Cashea en `src/lib/server/db/queries/sales/list.int.spec.ts` y crear `src/lib/server/db/queries/receivables.int.spec.ts`.

- [ ] **Step 4: Verificar tests, tipos y tamaño de archivos**

Run: `pnpm vitest run --project=server src/lib/shared/saleBalance.spec.ts src/lib/components/sales/payments/salePaymentSubmit.spec.ts && pnpm check && bash scripts/check-file-size.sh`
Expected: PASS (`0 errors`, ningún archivo `> 520` líneas).

- [ ] **Step 5: Commit**

```bash
git add src/lib/shared/saleBalance.ts src/lib/shared/saleBalance.spec.ts src/lib/server/db/queries/sales/shared.ts src/lib/server/db/queries/sales/reads.ts src/lib/server/db/queries/sales/list.int.spec.ts src/lib/server/db/queries/receivables.ts src/lib/server/db/queries/receivables.int.spec.ts src/routes/\(app\)/receivables/+page.svelte src/lib/server/db/queries/dashboard.ts src/lib/shared/quotes/convertedSale.ts src/lib/server/db/queries/customerHistory.ts src/lib/components/customers/CustomerSalesHistory.svelte src/lib/components/sales/SaleBalanceCell.svelte src/lib/components/sales/payments/salePaymentSubmit.ts src/lib/components/sales/payments/salePaymentSubmit.spec.ts src/lib/components/sales/payments/PaymentRailSection.svelte src/lib/server/sales/addSalePayment.ts
git commit -m "feat(sales): subtract casheaFinancedAmountUsd from customer balance and drop isCasheaPayment auto-flag"
```

---

### Task 2: Schemas (`SaleCasheaConfigSchema`) y Queries `cashea/orders.ts`

**Files:**
- Modify: `src/lib/schemas/cashea.ts`
- Test: `src/lib/schemas/cashea.spec.ts`
- Modify: `src/lib/schemas/sales.ts`
- Test: `src/lib/schemas/sales.spec.ts`
- Modify: `src/lib/schemas/quotes.ts`
- Test: `src/lib/schemas/quotes.spec.ts`
- Create: `src/lib/server/db/queries/cashea/orders.ts`

**Interfaces:**
- Consumes: `casheaOrders`, `casheaTranches`, `CasheaOrder`, `NewCasheaOrder`, `CasheaTranche`, `NewCasheaTranche` (`src/lib/server/db/schema/cashea.ts`), `CasheaOrderStatus`, `CasheaTrancheStatus`, `ALLOWED_CASHEA_INSTALLMENTS` (`src/lib/shared/enums/casheaTypes.ts`).
- Produces:
  - `src/lib/schemas/cashea.ts`:
    ```ts
    export const SaleCasheaConfigSchema = z.object({
    	planId: z.uuid('Seleccione un plan de Cashea'),
    	installmentsCount: z.union([z.literal(3), z.literal(6), z.literal(9)]),
    	initialAmountUsd: z.number().min(0, 'La inicial no puede ser negativa'),
    	casheaReference: z.string().trim().max(100, 'Máximo 100 caracteres').optional()
    });
    export type SaleCasheaConfigInput = z.infer<typeof SaleCasheaConfigSchema>;
    ```
  - `CreateSaleSchema`, `UpdateSaleSchema` (`src/lib/schemas/sales.ts`) & `ConvertQuoteSchema` (`src/lib/schemas/quotes.ts`): aceptan `cashea?: SaleCasheaConfigInput` opcional (preservando retrocompatibilidad con llamadas `{ isCashea: true }` sin `cashea`, que en servidor resuelven el plan predeterminado activo).
  - `src/lib/server/db/queries/cashea/orders.ts`:
    ```ts
    export type CasheaOrderWithTranches = CasheaOrder & { tranches: CasheaTranche[] };
    export type PendingCasheaTrancheInsert = Omit<NewCasheaTranche, 'casheaOrderId'>;
    export async function findCasheaOrderBySaleId(saleId: string, executor?: DbOrTx): Promise<CasheaOrderWithTranches | null>;
    export async function findCasheaOrderById(orderId: string, executor?: DbOrTx): Promise<CasheaOrderWithTranches | null>;
    export async function lockCasheaOrderBySaleId(saleId: string, executor?: DbOrTx): Promise<CasheaOrder | null>;
    export async function insertCasheaOrderWithTranches(order: NewCasheaOrder, tranches: PendingCasheaTrancheInsert[], executor?: DbOrTx): Promise<CasheaOrderWithTranches>;
    export async function replaceCasheaOrderAndTranches(orderId: string, orderUpdate: Partial<NewCasheaOrder>, tranches: PendingCasheaTrancheInsert[], executor?: DbOrTx): Promise<CasheaOrderWithTranches>;
    export async function updateCasheaOrderMetadata(orderId: string, patch: { casheaReference?: string | null; notes?: string | null; updatedAt: string }, executor?: DbOrTx): Promise<CasheaOrder>;
    export async function deleteUnsettledCasheaOrder(orderId: string, executor?: DbOrTx): Promise<void>;
    export async function cancelPendingCasheaTranchesForOrder(orderId: string, meta: { cancelledById: string; cancellationNotes: string; now: string }, executor?: DbOrTx): Promise<CasheaOrderWithTranches>;
    export async function recomputeCasheaOrderSettlementStatus(orderId: string, now: string, executor?: DbOrTx): Promise<CasheaOrderStatus>;
    ```

- [ ] **Step 1: Escribir los tests fallidos de schemas en `cashea.spec.ts`, `sales.spec.ts` y `quotes.spec.ts`**

Probar `SaleCasheaConfigSchema` (cuotas `3|6|9` válidas, `4` rechazada; `initialAmountUsd >= 0`; `casheaReference <= 100` trim), aceptación de `cashea` en `CreateSaleSchema`, `UpdateSaleSchema` y `ConvertQuoteSchema`, y que `{ id, isCashea: true }` sin `cashea` sigue siendo aceptado por `ConvertQuoteSchema`.

- [ ] **Step 2: Correr tests de schemas para verificar fallo**

Run: `pnpm vitest run --project=server src/lib/schemas/cashea.spec.ts src/lib/schemas/sales.spec.ts src/lib/schemas/quotes.spec.ts`
Expected: FAIL (`SaleCasheaConfigSchema` no exportado).

- [ ] **Step 3: Implementar `SaleCasheaConfigSchema`, extender `sales.ts` / `quotes.ts` (`<= 520` líneas) y crear `queries/cashea/orders.ts`**

1. Definir `SaleCasheaConfigSchema` en `src/lib/schemas/cashea.ts` e importarlo en `src/lib/schemas/sales.ts` (compactando comentarios en `sales.ts` para quedar `<= 510` líneas) y `src/lib/schemas/quotes.ts`.
2. Implementar `src/lib/server/db/queries/cashea/orders.ts` (`<= 270` líneas) con `executor: DbOrTx = db` en todas las funciones:
   - `tranches` siempre ordenados por `asc(casheaTranches.trancheNumber)`.
   - `recomputeCasheaOrderSettlementStatus(orderId, now, executor)`: lee la orden y sus tramos; si `order.cancelledAt !== null || order.status === CasheaOrderStatus.CANCELLED`, mantiene `CANCELLED`; si todos los tramos no cancelados están `SETTLED` (`settledCount > 0 && pendingCount === 0`) actualiza a `SETTLED`; si `settledCount > 0 && pendingCount > 0` actualiza a `PARTIALLY_SETTLED`; si `settledCount === 0` actualiza a `OPEN`.

- [ ] **Step 4: Correr tests de schemas, `pnpm check` y `check-file-size.sh`**

Run: `pnpm vitest run --project=server src/lib/schemas/cashea.spec.ts src/lib/schemas/sales.spec.ts src/lib/schemas/quotes.spec.ts && pnpm check && bash scripts/check-file-size.sh`
Expected: PASS (`sales.ts <= 515` líneas).

- [ ] **Step 5: Commit**

```bash
git add src/lib/schemas/cashea.ts src/lib/schemas/cashea.spec.ts src/lib/schemas/sales.ts src/lib/schemas/sales.spec.ts src/lib/schemas/quotes.ts src/lib/schemas/quotes.spec.ts src/lib/server/db/queries/cashea/orders.ts
git commit -m "feat(cashea): add SaleCasheaConfigSchema and cashea order/tranche queries"
```

---

### Task 3: Core Transaccional `ordersCore.ts` e Integración en `createSale`, `updateSale`, `cancelSale`, `voidSalePayment` y `convertQuoteToSale`

**Files:**
- Create: `src/lib/server/cashea/ordersCore.ts`
- Test: `src/lib/server/cashea/ordersCore.spec.ts`
- Create: `src/lib/server/cashea/ordersCore.int.spec.ts`
- Modify: `src/lib/server/sales/createSale.ts`
- Modify: `src/lib/server/sales/updateSale.ts`
- Modify: `src/lib/server/sales/cancelSale.ts`
- Modify: `src/lib/server/sales/voidSalePayment.ts`
- Modify: `src/lib/server/quotes/convertQuoteToSale.ts`
- Test: `src/lib/server/quotes/convertQuoteToSale.int.spec.ts`
- Modify: `src/lib/utils/saleDetail.ts`
- Test: `src/lib/utils/saleDetail.spec.ts`

**Interfaces:**
- Consumes: `SaleCasheaConfigInput` (`Task 2`), `queries/cashea/orders.ts` (`Task 2`), `queries/cashea/plans.ts` (`PR 1`), `computeCasheaOrderBreakdown` & `r2` (`PR 1`), `SALE_PAID_EPSILON` (`Task 1`).
- Produces:
  - `src/lib/server/cashea/ordersCore.ts`:
    ```ts
    export const MIN_CASHEA_FINANCED_USD = 1;
    export class CasheaOrderValidationError extends Error {}
    export interface PreparedCasheaOrder {
    	orderValues: Omit<NewCasheaOrder, 'saleId'>;
    	tranchesValues: PendingCasheaTrancheInsert[];
    	financedAmountUsd: number;
    }
    export async function prepareCasheaOrderForCreate(
    	params: { orderDateOrTimestamp: string; orderTotalUsd: number; config?: SaleCasheaConfigInput },
    	executor?: DbOrTx
    ): Promise<PreparedCasheaOrder>;
    export async function persistCasheaOrderOnCreate(
    	saleId: string,
    	prepared: PreparedCasheaOrder,
    	executor: DbOrTx
    ): Promise<CasheaOrderWithTranches>;
    export async function syncCasheaOrderOnSaleUpdate(
    	params: {
    		saleId: string;
    		previousIsCashea: boolean;
    		nextIsCashea: boolean;
    		previousCreatedAt: string;
    		nextCreatedAt: string;
    		previousTotalUsd: number;
    		nextTotalUsd: number;
    		paidAmountBcvUsd: number;
    		config?: Partial<SaleCasheaConfigInput>;
    		now: string;
    	},
    	executor: DbOrTx
    ): Promise<{
    	casheaFinancedAmountUsd: number;
    	auditAction:
    		| { kind: 'none' }
    		| { kind: 'created'; after: CasheaOrder }
    		| { kind: 'updated'; before: CasheaOrder; after: CasheaOrder }
    		| { kind: 'deleted'; before: CasheaOrder };
    }>;
    export async function cancelCasheaOrderOnSaleCancel(
    	saleId: string,
    	meta: { cancelledById: string; cancellationNotes: string; now: string },
    	executor: DbOrTx
    ): Promise<{ before: CasheaOrder; after: CasheaOrder } | null>;
    ```

- [ ] **Step 1: Escribir tests unitarios fallidos en `ordersCore.spec.ts` y `saleDetail.spec.ts`**

Cubrir en `src/lib/server/cashea/ordersCore.spec.ts` (mockeando queries o funciones puras de validación/transición):
1. Rechazo cuando `financedAmountUsd < 1.00` (`"El monto financiado por Cashea debe ser al menos $1.00"`), cuando el plan está inactivo en alta nueva o cuando `installmentsCount` no pertenece a `plan.allowedInstallments`.
2. Fallback limpio al plan predeterminado activo (`findCurrentDefaultCasheaPlan`, o `seedDefaultCasheaPlans` si la BD de test aún no tenía seed) cuando `config` viene `undefined` en `{ isCashea: true }`.
3. `syncCasheaOrderOnSaleUpdate`:
   - `true → false` sin tramos `SETTLED` → llama `deleteUnsettledCasheaOrder` y devuelve `casheaFinancedAmountUsd: 0`.
   - `true → true` sin cambiar `planId` → preserva `existingOrder.snapshot*` rates al recalcular con el nuevo `nextTotalUsd`.
   - Con `>= 1` tramo `SETTLED` → lanza `CasheaOrderValidationError` si cambia `nextIsCashea` (`false`), `nextTotalUsd`, `planId`, `installmentsCount`, `initialAmountUsd` o día Caracas (`toCaracasISODate(nextCreatedAt)`), pero permite actualizar `casheaReference` o mantener todo igual cuando solo cambiaron notas/cliente/grupos.
4. `cancelCasheaOrderOnSaleCancel` cancela solo tramos `PENDING` y devuelve `{ before, after }`.
En `src/lib/utils/saleDetail.spec.ts`, verificar que `casheaFinancedAmountUsd` se formatea como moneda (`$60,00`).

- [ ] **Step 2: Correr tests unitarios para verificar que fallan**

Run: `pnpm vitest run --project=server src/lib/server/cashea/ordersCore.spec.ts src/lib/utils/saleDetail.spec.ts`
Expected: FAIL (`ordersCore.ts` no existe).

- [ ] **Step 3: Implementar `ordersCore.ts` y conectarlo a los 5 cores (`createSale`, `updateSale`, `cancelSale`, `voidSalePayment`, `convertQuoteToSale`)**

1. Crear `src/lib/server/cashea/ordersCore.ts` (`<= 280` líneas) y `src/lib/server/cashea/ordersCore.int.spec.ts` (cubriendo `true → false → true` sin `23505`, bloqueo con tramo `SETTLED` y cancelación parcial).
2. `src/lib/server/sales/createSale.ts`: si `isCashea || data.cashea`, ejecutar `prepareCasheaOrderForCreate({ orderDateOrTimestamp: createdAt, orderTotalUsd: total, config: data.cashea }, tx)` dentro de `tx`, pasar `isCashea: true, casheaFinancedAmountUsd: prepared.financedAmountUsd` a `insertSale`, llamar `persistCasheaOrderOnCreate(newSale.id, prepared, tx)` y auditar `logCreate('cashea_order', ...)` fuera de `tx`. Capturar `CasheaOrderValidationError` → `{ success: false, error }`.
3. `src/lib/server/sales/updateSale.ts` (**mantener `<= 515` líneas** compactando bloques repetidos de restauración de stock o comentarios): dentro de `tx` tras calcular `newTotal`, llamar `syncCasheaOrderOnSaleUpdate(...)` (`CasheaOrderValidationError` → `SaleUpdateError`), escribir `casheaFinancedAmountUsd` y `isCashea` tanto en `updateData` (rama con ítems) como en `headerUpdate` (rama solo cabecera), y emitir `auditService.logCreate/logUpdate/logDelete('cashea_order', ...)` post-tx.
   - **Guard de sobrepago (reemplaza al chequeo actual `newTotal < paidAmountBcvUsd - 0.01`):** `syncCasheaOrderOnSaleUpdate` valida dentro de la `tx` que `paidAmountBcvUsd + nextCasheaFinancedAmountUsd <= nextTotalUsd + SALE_PAID_EPSILON` (recibe `paidAmountBcvUsd` del row bloqueado como parámetro) con error `'Lo cobrado en tienda (USD X) más lo financiado por Cashea (USD Y) supera el total de la venta (USD Z). Ajusta la inicial o anula un pago.'`. Para ventas sin Cashea `nextCasheaFinancedAmountUsd = 0`, así que se conserva exactamente la regla vieja.
4. `src/lib/server/sales/cancelSale.ts`: dentro de `tx`, llamar `cancelCasheaOrderOnSaleCancel(data.id, { cancelledById: ctx.userId!, cancellationNotes: data.reason, now }, tx)`, incluir `casheaFinancedAmountUsd: 0` en `updateSaleQuery`, y auditar `logUpdate('cashea_order', ...)` post-tx.
5. `src/lib/server/sales/voidSalePayment.ts`: calcular `const remainingStoreDebt = sale.total - newPaidAmount - sale.casheaFinancedAmountUsd;` y comparar `remainingStoreDebt > SALE_PAID_EPSILON` en las líneas de reapertura (`COMPLETED → PENDING`, `READY → IN_PROGRESS`) y en `statusChangedByVoid`.
6. `src/lib/server/quotes/convertQuoteToSale.ts`: cuando `effectiveIsCashea = Boolean(data.cashea) || (data.isCashea ?? freshQuote.isCashea)` es `true`, preparar y persistir `cashea_order` + `cashea_tranches` con `totals.total` dentro de `tx` (`ConversionError` si falla validación), guardar `casheaFinancedAmountUsd` en `createSale` y auditar `logCreate('cashea_order', ...)` post-tx; actualizar `convertQuoteToSale.int.spec.ts` para verificar creación de orden Cashea y tramos.
7. Agregar `'casheaFinancedAmountUsd'` a `MONEY_FIELDS` en `src/lib/utils/saleDetail.ts`.

- [ ] **Step 4: Correr tests, `pnpm check` y `check-file-size.sh`**

Run: `pnpm vitest run --project=server src/lib/server/cashea/ordersCore.spec.ts src/lib/utils/saleDetail.spec.ts src/lib/server/sales/saleAuditDiff.spec.ts && pnpm check && bash scripts/check-file-size.sh`
Expected: PASS (`updateSale.ts <= 515` líneas, `0 errors`).

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/cashea/ordersCore.ts src/lib/server/cashea/ordersCore.spec.ts src/lib/server/cashea/ordersCore.int.spec.ts src/lib/server/sales/createSale.ts src/lib/server/sales/updateSale.ts src/lib/server/sales/cancelSale.ts src/lib/server/sales/voidSalePayment.ts src/lib/server/quotes/convertQuoteToSale.ts src/lib/server/quotes/convertQuoteToSale.int.spec.ts src/lib/utils/saleDetail.ts src/lib/utils/saleDetail.spec.ts
git commit -m "feat(cashea): wire transactional Cashea orders into sale and quote lifecycles"
```

---

### Task 4: Selector UI Reutilizable (`CasheaFinancingForm`) en Wizard, Conversión de Presupuesto, Edición y Detalle `/sales/[id]`

**Files:**
- Modify: `vite.config.ts`
- Create: `src/lib/components/cashea/sales/casheaSaleDraft.ts`
- Test: `src/lib/components/cashea/sales/casheaSaleDraft.spec.ts`
- Create: `src/lib/components/cashea/sales/CasheaFinancingForm.svelte`
- Create: `src/lib/components/cashea/sales/SaleCasheaDetailCard.svelte`
- Modify: `src/routes/(app)/sales/new/+page.server.ts`
- Modify: `src/routes/(app)/sales/new/+page.svelte`
- Modify: `src/lib/components/sales/NewSaleForm.svelte`
- Modify: `src/lib/components/sales/SaleStep3Summary.svelte`
- Modify: `src/routes/(app)/quotes/[id]/+page.server.ts`
- Modify: `src/routes/(app)/quotes/[id]/+page.svelte`
- Modify: `src/lib/components/quotes/convert/QuoteConvertModal.svelte`
- Modify: `src/routes/(app)/sales/[id]/+page.server.ts`
- Modify: `src/routes/(app)/sales/[id]/+page.svelte`
- Modify: `src/lib/components/sales/detail/SaleDetailHero.svelte`
- Modify: `src/lib/components/sales/detail/SalePaymentsHistoryDrawer.svelte`
- Modify: `src/lib/components/sales/EditSaleModal.svelte`
- Modify: `src/lib/components/sales/editSale/EditSaleModalHeader.svelte`
- Modify: `src/lib/components/sales/editSale/submitEditSale.ts`
- Test: `src/lib/components/sales/editSale/submitEditSale.spec.ts`

**Interfaces:**
- Consumes: `CasheaPlan`, `CasheaOrderWithTranches`, `SaleCasheaConfigInput`, `computeCasheaOrderBreakdown`, `saleBalance`, `saleIsPaid`, `salePaymentPercent`.
- Produces:
  - `src/lib/components/cashea/sales/casheaSaleDraft.ts`:
    ```ts
    export interface CasheaSaleDraft {
    	planId: string;
    	installmentsCount: CasheaInstallmentCount;
    	initialAmountUsd: number | string | null;
    	initialTouched: boolean;
    	casheaReference: string;
    	/** Edición: financiado ya aprobado en Cashea; se mantiene fijo al cambiar el total salvo que el operador toque inicial/plan/cuotas. */
    	financedAnchorUsd: number | null;
    }
    export function createInitialCasheaSaleDraft(plans: readonly CasheaPlan[], totalUsd: number, existing?: CasheaOrder | null): CasheaSaleDraft;
    export function applyPlanToCasheaDraft(draft: CasheaSaleDraft, plan: CasheaPlan, totalUsd: number): CasheaSaleDraft;
    export function syncCasheaDraftForTotal(draft: CasheaSaleDraft, plans: readonly CasheaPlan[], totalUsd: number): CasheaSaleDraft;
    export function getCasheaSaleDraftErrors(draft: CasheaSaleDraft, plans: readonly CasheaPlan[], totalUsd: number): string[];
    export function previewCasheaSaleDraft(draft: CasheaSaleDraft, plans: readonly CasheaPlan[], totalUsd: number, orderDateIso: string, existing?: CasheaOrder | null): CasheaOrderCalcResult | null;
    export function toSaleCasheaConfigInput(draft: CasheaSaleDraft): SaleCasheaConfigInput;
    export function hasCasheaDraftChanges(existing: CasheaOrder | null, isCashea: boolean, draft: CasheaSaleDraft, nextTotalUsd: number, nextOrderDateIso: string): boolean;
    ```

- [ ] **Step 1: Agregar `'src/lib/components/cashea/**/*.ts'` a `vite.config.ts` y escribir tests fallidos en `casheaSaleDraft.spec.ts` y `submitEditSale.spec.ts`**

Probar en `casheaSaleDraft.spec.ts`:
- Selección automática del plan con `isDefault && isActive` (`STANDARD_5_4` → 3 cuotas, inicial `40%` de `totalUsd`), `NIVEL_6` (`0%` → `$0.00`), `PRIMEROS_6` (`defaultInitialPct === null` → sugiere `40%` editable con chips `0% / 40% / 50% / 60%`).
- Recálculo automático de inicial mientras `initialTouched === false` al cambiar `totalUsd` o de plan; preservación del monto manual cuando `initialTouched === true`.
- Error de validación cuando `totalUsd - initialAmountUsd < 1.00` o `initialAmountUsd < 0`.
- Detección de `hasCasheaDraftChanges` al cambiar plan, cuotas, inicial, referencia o total.
- **Modo edición con orden existente (financiado anclado):** `createInitialCasheaSaleDraft(plans, 100, existingOrder /* financed 60 */)` deja `financedAnchorUsd = 60`; `syncCasheaDraftForTotal(draft, plans, 115)` devuelve `initialAmountUsd = 55` (financiado sigue `60`); con `initialTouched === true` (el operador editó la inicial) se respeta su inicial y el financiado pasa a `total - inicial`; con `total = 50 < 60` `getCasheaSaleDraftErrors` reporta `'El nuevo total (USD 50,00) es menor que lo financiado por Cashea (USD 60,00). Ajusta la inicial o el financiamiento.'`.

- [ ] **Step 2: Correr tests unitarios para verificar fallo**

Run: `pnpm vitest run --project=server src/lib/components/cashea/sales/casheaSaleDraft.spec.ts src/lib/components/sales/editSale/submitEditSale.spec.ts`
Expected: FAIL (`casheaSaleDraft.ts` no existe).

- [ ] **Step 3: Implementar `casheaSaleDraft.ts`, `CasheaFinancingForm.svelte`, `SaleCasheaDetailCard.svelte` y conectar los 4 flujos UI**

1. Implementar `casheaSaleDraft.ts` (`<= 210` líneas), `CasheaFinancingForm.svelte` (`<= 240` líneas: selector de plan activo + plan histórico actual si en edición estaba inactivo, pills de cuotas permitidas, input USD de inicial en tienda + chips rápidos `0% / 40% / 50% / 60%`, referencia Cashea opcional, desglose en vivo de Monto Financiado + Tramos con fechas estimadas de ciclo/depósito, y modo `locked={hasSettledTranches}` donde solo `casheaReference` es editable) y `SaleCasheaDetailCard.svelte` (`<= 180` líneas: card para el rail derecho de `/sales/[id]` mostrando plan, cuotas, inicial, financiado, referencia y estado de cada tramo `Pendiente / Conciliado / Cancelado`).
2. **Wizard Nueva Venta:** cargar `casheaPlans = await getCasheaPlans({ includeInactive: false })` en `sales/new/+page.server.ts`; pasar a `NewSaleForm.svelte` y `SaleStep3Summary.svelte` (con props opcionales para que `NewQuoteForm.svelte` siga intacto); bloquear submit en Step 3 si `isCashea && casheaErrors.length > 0`; enviar `cashea: isCashea ? toSaleCasheaConfigInput(casheaDraft) : undefined` en `createSale(...)`.
3. **Conversión de Presupuesto:** cargar `casheaPlans` en `quotes/[id]/+page.server.ts`; en `QuoteConvertModal.svelte` montar `<CasheaFinancingForm>` debajo del checkbox de Cashea cuando `isCashea === true`, sumar errores de Cashea a `missing` (para `TriggerTooltip`) y enviar `cashea` a `convertQuoteToSale(...)`.
4. **Detalle y Edición de Venta (`/sales/[id]` y `EditSaleModal`):**
   - En `sales/[id]/+page.server.ts`, cargar `casheaOrder = findCasheaOrderBySaleId(params.id)` y `casheaPlans = getCasheaPlans({ includeInactive: false })` dentro del `Promise.all`.
   - En `sales/[id]/+page.svelte` (**compactar wrappers 1-liner para quedar `<= 505` líneas**): usar `saleBalance(sale)`, `salePaymentPercent(sale)` y `saleIsPaid(sale)` en `remainingBcvUsd`, `paymentProgressPercent` y `handlePaymentAdded`; pasar `casheaFinancedAmount={sale.casheaFinancedAmountUsd}` a `SaleDetailHero` y `SalePaymentsHistoryDrawer`; montar `<SaleCasheaDetailCard order={data.casheaOrder} />` cuando exista orden Cashea.
   - En `EditSaleModal.svelte` (**mantener `<= 515` líneas**) + `EditSaleModalHeader.svelte` + `submitEditSale.ts`: cuando `mode === 'sale'`, bloquear el toggle de Cashea y cambios de total/fecha si `casheaOrder?.tranches.some(t => t.status === 'SETTLED')` con `TriggerTooltip`, renderizar `<CasheaFinancingForm>` cuando `isCashea` esté activo, incluir `hasCasheaDraftChanges` en `hasChanges` y enviar `cashea` en `updateSale`.

- [ ] **Step 4: Correr tests, lint, `pnpm check` y `check-file-size.sh`**

Run: `pnpm vitest run --project=server src/lib/components/cashea/sales/casheaSaleDraft.spec.ts src/lib/components/sales/editSale/submitEditSale.spec.ts && pnpm check && bash scripts/check-file-size.sh`
Expected: PASS (`0 errors`, ningún archivo `> 520` líneas).

- [ ] **Step 5: Commit**

```bash
git add vite.config.ts src/lib/components/cashea/sales/ src/routes/\(app\)/sales/new/ src/lib/components/sales/NewSaleForm.svelte src/lib/components/sales/SaleStep3Summary.svelte src/routes/\(app\)/quotes/\[id\]/ src/lib/components/quotes/convert/QuoteConvertModal.svelte src/routes/\(app\)/sales/\[id\]/ src/lib/components/sales/detail/SaleDetailHero.svelte src/lib/components/sales/detail/SalePaymentsHistoryDrawer.svelte src/lib/components/sales/EditSaleModal.svelte src/lib/components/sales/editSale/EditSaleModalHeader.svelte src/lib/components/sales/editSale/submitEditSale.ts src/lib/components/sales/editSale/submitEditSale.spec.ts
git commit -m "feat(sales,quotes): add Cashea financing selector, detail card, and edit guards"
```

---

### Task 5: Impresión (Tickera 80mm y PDF Media Carta) y Sincronización de Docs de Dominio

**Files:**
- Modify: `src/lib/shared/tickera.ts`
- Test: `src/lib/shared/tickera.spec.ts`
- Modify: `src/lib/remote/printing.remote.ts`
- Modify: `src/routes/(print)/print/sale/[id]/+page.server.ts`
- Modify: `src/routes/(print)/print/sale/[id]/+page.svelte`
- Modify: `src/lib/components/sales/print/receiptData.ts`
- Create: `src/lib/components/sales/print/receiptData.spec.ts`
- Modify: `src/lib/components/sales/print/ReceiptSummaryGrid.svelte`
- Modify: `docs/agents/cashea.md`
- Modify: `docs/agents/sales.md`
- Modify: `docs/agents/quotes.md`
- Modify: `docs/agents/receivables.md`
- Modify: `docs/agents/payments.md`
- Modify: `docs/agents/printing.md`
- Modify: `docs/agents/dashboard.md`
- Modify: `docs/agents/customers.md`

**Interfaces:**
- Consumes: `sale.casheaFinancedAmountUsd`, `findCasheaOrderBySaleId`, `saleBalance`.
- Produces:
  - `TickeraSaleInput` (`src/lib/shared/tickera.ts`): agrega `casheaFinancedAmountUsd?: number`.
  - `ReceiptViewModel` (`src/lib/components/sales/print/receiptData.ts`): agrega `casheaFinancedAmountUsd: number`, `casheaInstallmentsCount: number | null`, `casheaReference: string | null`, y calcula `remainingAmount = saleBalance(sale)`.

- [ ] **Step 1: Escribir tests fallidos en `tickera.spec.ts` y `receiptData.spec.ts`**

En `src/lib/shared/tickera.spec.ts`:
- Venta Cashea `$100` (`casheaFinancedAmountUsd: 60`, `bcvRate: 50` → `totalBs: 5000`), cliente apenas pagó `$10` (`500 Bs`): la línea `{ method: 'Cashea' }` debe ser `3000 Bs` (`$60 × 50`), NO `4500 Bs`.
- Misma venta cuando el cliente ya pagó los `$40` completos (`2000 Bs`): `{ method: 'Cashea', amount: 3000 }` y `Σ payments === totalBs` exacto (absorbiendo `±0.01 Bs` de redondeo).
- Venta legacy `isCashea: true` con `casheaFinancedAmountUsd: 0` (o omitido): mantiene `r2(totalBs - paidBs)` sin regresión.
En `src/lib/components/sales/print/receiptData.spec.ts`:
- Venta Cashea `$100` con `$60` financiados (`6` cuotas) y `$40` cobrados en tienda → `remainingAmount: 0`, `showRemainingAmount: false`, `casheaFinancedAmountUsd: 60`, `casheaInstallmentsCount: 6`.
- Misma venta con `$10` cobrados en tienda → `remainingAmount: 30`, `showRemainingAmount: true`.
- Venta Nivel 6 (`$0` inicial, `$100` financiados, `payments: []`) → `remainingAmount: 0`, `showRemainingAmount: false`, `casheaFinancedAmountUsd: 100`.

- [ ] **Step 2: Correr tests unitarios para verificar fallo**

Run: `pnpm vitest run --project=server src/lib/shared/tickera.spec.ts src/lib/components/sales/print/receiptData.spec.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar los ajustes en Tickera, PDF Media Carta y sincronizar `docs/agents/*.md`**

1. Actualizar `src/lib/shared/tickera.ts` y pasar `casheaFinancedAmountUsd: sale.casheaFinancedAmountUsd` desde `src/lib/remote/printing.remote.ts`.
2. En `src/routes/(print)/print/sale/[id]/+page.server.ts`, cargar `casheaOrder = await findCasheaOrderBySaleId(saleId)` en el `Promise.all` y pasarlo a `+page.svelte` → `buildReceiptViewModel(sale, items, payments, settings, casheaOrder)`.
3. En `src/lib/components/sales/print/receiptData.ts` y `ReceiptSummaryGrid.svelte`:
   - `remainingAmount = saleBalance(sale)` y `showRemainingAmount = (payments.length > 0 || sale.casheaFinancedAmountUsd > 0) && remainingAmount > 0.01`.
   - Contabilizar `+ (sale.casheaFinancedAmountUsd > 0 ? 1 : 0)` en `paymentCount` de `hasHalfLetterReceiptOverflowRisk`.
   - En `ReceiptSummaryGrid.svelte`: mostrar fila `Financiado Cashea ({N} cuotas): $XX,XX` en el recuadro de pagos (incluso cuando `payments.length === 0` en Nivel 6 `0%` inicial) y desglosar `Financiado Cashea` / `Monto pendiente` limpio en `Totales`.
4. Sincronizar `docs/agents/{cashea,sales,quotes,receivables,payments,printing,dashboard,customers}.md` con las nuevas reglas, contratos y endpoints/queries.

- [ ] **Step 4: Ejecutar todos los gates de verificación de PR 2**

Run: `pnpm lint && pnpm check && pnpm test:unit && bash scripts/check-file-size.sh && pnpm agents:coverage && pnpm agents:docs && node scripts/check-agents-docs.mjs origin/main`
Expected: PASS con `0 errors`, `0 warnings` en `check-agents-docs` y todos los archivos `<= 520` líneas.

- [ ] **Step 5: Commit**

```bash
git add src/lib/shared/tickera.ts src/lib/shared/tickera.spec.ts src/lib/remote/printing.remote.ts src/routes/\(print\)/print/sale/\[id\]/ src/lib/components/sales/print/ docs/agents/
git commit -m "feat(printing,docs): render Cashea breakdown on tickera and PDF receipts and sync domain docs"
```
