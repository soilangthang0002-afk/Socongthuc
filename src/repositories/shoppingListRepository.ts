import { reqToPromise, runReadTransaction, runWriteTransaction, STORES } from '../db/indexedDb';
import { ShoppingList, ShoppingListItem } from '../types/recipe';

export const shoppingListRepository = {
  async getAllLists(): Promise<ShoppingList[]> {
    const lists = await runReadTransaction(STORES.SHOPPING_LISTS, (tx) =>
      reqToPromise<ShoppingList[]>(tx.objectStore(STORES.SHOPPING_LISTS).getAll())
    );
    return lists.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  },

  async saveList(list: ShoppingList): Promise<ShoppingList> {
    await runWriteTransaction(STORES.SHOPPING_LISTS, (tx) => {
      tx.objectStore(STORES.SHOPPING_LISTS).put(list);
    });
    return list;
  },

  async deleteList(listId: string): Promise<void> {
    await runWriteTransaction([STORES.SHOPPING_LISTS, STORES.SHOPPING_LIST_ITEMS], async (tx) => {
      tx.objectStore(STORES.SHOPPING_LISTS).delete(listId);
      const itemStore = tx.objectStore(STORES.SHOPPING_LIST_ITEMS);
      const index = itemStore.index('listId');
      const items = await reqToPromise<ShoppingListItem[]>(index.getAll(listId));
      for (const item of items) {
        itemStore.delete(item.id);
      }
    });
  },

  async getItemsByListId(listId: string): Promise<ShoppingListItem[]> {
    const items = await runReadTransaction(STORES.SHOPPING_LIST_ITEMS, (tx) =>
      reqToPromise<ShoppingListItem[]>(
        tx.objectStore(STORES.SHOPPING_LIST_ITEMS).index('listId').getAll(listId)
      )
    );
    return items.sort((a, b) => a.order - b.order);
  },

  async saveItem(item: ShoppingListItem): Promise<ShoppingListItem> {
    await runWriteTransaction(STORES.SHOPPING_LIST_ITEMS, (tx) => {
      tx.objectStore(STORES.SHOPPING_LIST_ITEMS).put(item);
    });
    return item;
  },

  async saveItems(items: ShoppingListItem[]): Promise<void> {
    if (items.length === 0) return;
    await runWriteTransaction(STORES.SHOPPING_LIST_ITEMS, (tx) => {
      const store = tx.objectStore(STORES.SHOPPING_LIST_ITEMS);
      for (const item of items) {
        store.put(item);
      }
    });
  },

  async deleteItem(id: string): Promise<void> {
    await runWriteTransaction(STORES.SHOPPING_LIST_ITEMS, (tx) => {
      tx.objectStore(STORES.SHOPPING_LIST_ITEMS).delete(id);
    });
  },

  async clearCheckedItems(listId: string): Promise<void> {
    const items = await this.getItemsByListId(listId);
    const checked = items.filter((i) => i.checked);
    if (checked.length === 0) return;
    await runWriteTransaction(STORES.SHOPPING_LIST_ITEMS, (tx) => {
      const store = tx.objectStore(STORES.SHOPPING_LIST_ITEMS);
      for (const item of checked) {
        store.delete(item.id);
      }
    });
  },

  async replaceItemsAtomic(deleteIds: string[], putItems: ShoppingListItem[]): Promise<void> {
    if (deleteIds.length === 0 && putItems.length === 0) return;
    await runWriteTransaction(STORES.SHOPPING_LIST_ITEMS, (tx) => {
      const store = tx.objectStore(STORES.SHOPPING_LIST_ITEMS);
      for (const id of deleteIds) {
        store.delete(id);
      }
      for (const item of putItems) {
        store.put(item);
      }
    });
  },
};
