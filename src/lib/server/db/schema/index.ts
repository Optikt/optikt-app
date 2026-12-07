// Schema barrel export
// Re-exports all tables and types from individual schema files

// Base tables (no dependencies)
export * from './users';
export * from './userPreferences';
export * from './brands';
export * from './suppliers';
export * from './customers';
export * from './settings';
export * from './materials';
export * from './brandAccessories';

// Dependent tables
export * from './brandSuppliers';
export * from './sessions';
export * from './products';
export * from './lenses';
export * from './prescriptions';
export * from './sales';
export * from './quotes';

// Purchase & Inventory
export * from './purchaseOrders';
export * from './inventoryLots';
export * from './inventoryMovements';
export * from './inventoryCount';

// Cash & Finances
export * from './cashExpenses';
export * from './cashea';

// Support
export * from './supportTickets';

// Audit / History
export * from './changeHistory';
export * from './deletedItems';
export * from './notifications';
