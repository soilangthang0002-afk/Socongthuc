import { SubCategory } from '../types/recipe';

export const DEFAULT_SUBCATEGORIES: SubCategory[] = [
  // Món ăn — food
  { id: 'food_khai_vi', mainCategory: 'food', name: 'Khai vị', order: 1, isDefault: true, isHidden: false },
  { id: 'food_mon_chinh', mainCategory: 'food', name: 'Món chính', order: 2, isDefault: true, isHidden: false },
  { id: 'food_mon_phu', mainCategory: 'food', name: 'Món phụ', order: 3, isDefault: true, isHidden: false },
  { id: 'food_canh', mainCategory: 'food', name: 'Canh', order: 4, isDefault: true, isHidden: false },
  { id: 'food_sup', mainCategory: 'food', name: 'Súp', order: 5, isDefault: true, isHidden: false },
  { id: 'food_mon_chien', mainCategory: 'food', name: 'Món chiên', order: 6, isDefault: true, isHidden: false },
  { id: 'food_mon_xao', mainCategory: 'food', name: 'Món xào', order: 7, isDefault: true, isHidden: false },
  { id: 'food_mon_hap', mainCategory: 'food', name: 'Món hấp', order: 8, isDefault: true, isHidden: false },
  { id: 'food_mon_nuong', mainCategory: 'food', name: 'Món nướng', order: 9, isDefault: true, isHidden: false },
  { id: 'food_mon_kho', mainCategory: 'food', name: 'Món kho', order: 10, isDefault: true, isHidden: false },
  { id: 'food_mon_luoc', mainCategory: 'food', name: 'Món luộc', order: 11, isDefault: true, isHidden: false },
  { id: 'food_goi_salad', mainCategory: 'food', name: 'Gỏi / Salad', order: 12, isDefault: true, isHidden: false },
  { id: 'food_banh', mainCategory: 'food', name: 'Bánh', order: 13, isDefault: true, isHidden: false },
  { id: 'food_an_vat', mainCategory: 'food', name: 'Ăn vặt', order: 14, isDefault: true, isHidden: false },
  { id: 'food_khac', mainCategory: 'food', name: 'Khác', order: 15, isDefault: true, isHidden: false },

  // Đồ uống — beverage
  { id: 'bev_nuoc_ep', mainCategory: 'beverage', name: 'Nước ép', order: 1, isDefault: true, isHidden: false },
  { id: 'bev_sinh_to', mainCategory: 'beverage', name: 'Sinh tố', order: 2, isDefault: true, isHidden: false },
  { id: 'bev_tra', mainCategory: 'beverage', name: 'Trà', order: 3, isDefault: true, isHidden: false },
  { id: 'bev_ca_phe', mainCategory: 'beverage', name: 'Cà phê', order: 4, isDefault: true, isHidden: false },
  { id: 'bev_sua', mainCategory: 'beverage', name: 'Sữa', order: 5, isDefault: true, isHidden: false },
  { id: 'bev_giai_khat', mainCategory: 'beverage', name: 'Đồ uống giải khát', order: 6, isDefault: true, isHidden: false },
  { id: 'bev_nong', mainCategory: 'beverage', name: 'Đồ uống nóng', order: 7, isDefault: true, isHidden: false },
  { id: 'bev_lanh', mainCategory: 'beverage', name: 'Đồ uống lạnh', order: 8, isDefault: true, isHidden: false },
  { id: 'bev_len_men', mainCategory: 'beverage', name: 'Đồ uống lên men', order: 9, isDefault: true, isHidden: false },
  { id: 'bev_khac', mainCategory: 'beverage', name: 'Khác', order: 10, isDefault: true, isHidden: false },

  // Nước sốt — sauce
  { id: 'sauce_nuoc_cham', mainCategory: 'sauce', name: 'Nước chấm', order: 1, isDefault: true, isHidden: false },
  { id: 'sauce_che_bien', mainCategory: 'sauce', name: 'Nước sốt chế biến', order: 2, isDefault: true, isHidden: false },
  { id: 'sauce_uop', mainCategory: 'sauce', name: 'Sốt ướp', order: 3, isDefault: true, isHidden: false },
  { id: 'sauce_salad', mainCategory: 'sauce', name: 'Sốt trộn salad', order: 4, isDefault: true, isHidden: false },
  { id: 'sauce_an_kem', mainCategory: 'sauce', name: 'Sốt ăn kèm', order: 5, isDefault: true, isHidden: false },
  { id: 'sauce_nen', mainCategory: 'sauce', name: 'Sốt nền', order: 6, isDefault: true, isHidden: false },
  { id: 'sauce_khac', mainCategory: 'sauce', name: 'Khác', order: 7, isDefault: true, isHidden: false },
];
