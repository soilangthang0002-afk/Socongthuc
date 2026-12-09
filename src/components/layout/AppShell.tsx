import { ReactNode } from 'react';
import {
  BookOpen,
  Heart,
  Home,
  Plus,
  Settings,
  ShoppingBag,
  WifiOff,
} from 'lucide-react';
import { NavTab } from '../../types/recipe';
import { PWAInstallButton } from '../pwa/PWAInstallButton';
import { PwaUpdateBanner } from '../pwa/PwaUpdateBanner';

interface AppShellProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  onCreateRecipe: () => void;
  isOffline: boolean;
  favoriteCount: number;
  shoppingUncheckedCount: number;
  hasUnsavedDrafts?: boolean;
  children: ReactNode;
}

const NAV_ITEMS: Array<{
  id: NavTab;
  label: string;
  shortLabel: string;
  icon: typeof Home;
}> = [
  { id: 'home', label: 'Trang chủ', shortLabel: 'Trang chủ', icon: Home },
  { id: 'library', label: 'Thư viện công thức', shortLabel: 'Thư viện', icon: BookOpen },
  { id: 'favorites', label: 'Yêu thích', shortLabel: 'Yêu thích', icon: Heart },
  { id: 'shopping', label: 'Danh sách mua sắm', shortLabel: 'Mua sắm', icon: ShoppingBag },
  { id: 'settings', label: 'Cài đặt', shortLabel: 'Cài đặt', icon: Settings },
];

export function AppShell({
  activeTab,
  onSelectTab,
  onCreateRecipe,
  isOffline,
  favoriteCount,
  shoppingUncheckedCount,
  hasUnsavedDrafts = false,
  children,
}: AppShellProps) {
  return (
    <div className="min-h-[100dvh] w-full max-w-full flex bg-[#FAFAF8] dark:bg-[#121413] text-[#1A1C1B] dark:text-[#F2F1EC]">
      {/* Desktop & iPad Landscape Sidebar */}
      <aside className="no-print hidden lg:flex lg:flex-col lg:w-64 lg:fixed lg:inset-y-0 border-r border-[#E6E4DD] dark:border-[#2A2F2C] bg-white dark:bg-[#1A1D1B]">
        <div className="px-6 pt-7 pb-5">
          <button
            type="button"
            onClick={() => onSelectTab('home')}
            className="text-left focus-visible:outline-2 focus-visible:outline-[#2F5D50] rounded-lg"
          >
            <span className="font-display text-2xl font-semibold tracking-tight text-[#1A1C1B] dark:text-[#F2F1EC] whitespace-nowrap">
              Sổ Công Thức
            </span>
          </button>
        </div>

        <div className="px-4 pb-4">
          <button
            type="button"
            onClick={onCreateRecipe}
            className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-[#2F5D50] hover:bg-[#264C41] dark:bg-[#4E9A84] dark:hover:bg-[#418471] text-white dark:text-[#121413] text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
          >
            <Plus className="w-4 h-4 shrink-0" />
            <span>Thêm công thức</span>
          </button>
        </div>

        <nav className="flex-1 px-3 py-2 space-y-1" aria-label="Điều hướng chính">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            const count =
              item.id === 'favorites' && favoriteCount > 0
                ? favoriteCount
                : item.id === 'shopping' && shoppingUncheckedCount > 0
                  ? shoppingUncheckedCount
                  : null;

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-xl text-sm font-medium flex items-center justify-between gap-3 transition-colors whitespace-nowrap ${
                  isActive
                    ? 'bg-[#2F5D50]/10 text-[#2F5D50] dark:bg-[#4E9A84]/15 dark:text-[#7AC4AE]'
                    : 'text-[#5C615E] dark:text-[#A4A9A5] hover:bg-[#F3F2EE] dark:hover:bg-[#232725] hover:text-[#1A1C1B] dark:hover:text-[#F2F1EC]'
                }`}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <Icon className="w-4 h-4 shrink-0" strokeWidth={isActive ? 2.2 : 1.8} />
                  <span className="truncate">{item.label}</span>
                </span>
                {count !== null && (
                  <span className="text-xs tabular-nums text-[#5C615E] dark:text-[#A4A9A5]">
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="px-4 pb-4 space-y-2">
          <PWAInstallButton compact />
          {isOffline && (
            <div className="px-3.5 py-2.5 rounded-xl bg-[#F3F2EE] dark:bg-[#232725] text-xs text-[#5C615E] dark:text-[#A4A9A5] flex items-center gap-2">
              <WifiOff className="w-3.5 h-3.5 shrink-0" />
              <span>Đang ngoại tuyến · Lưu cục bộ</span>
            </div>
          )}
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        {/* Mobile Compact Top Header (notch-safe) */}
        <header className="no-print lg:hidden sticky top-0 z-30 min-h-[52px] py-1.5 px-3 sm:px-4 pt-[max(0.375rem,env(safe-area-inset-top))] bg-[#FAFAF8]/90 dark:bg-[#121413]/90 backdrop-blur-md border-b border-[#E6E4DD] dark:border-[#2A2F2C] flex items-center justify-between gap-2 min-w-0">
          <button
            type="button"
            onClick={() => onSelectTab('home')}
            className="font-display text-base sm:text-lg font-semibold tracking-tight text-[#1A1C1B] dark:text-[#F2F1EC] whitespace-nowrap truncate min-w-0 shrink"
          >
            Sổ Công Thức
          </button>

          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 shrink-0">
            <PWAInstallButton compact />
            {isOffline && (
              <span
                className="inline-flex items-center gap-1 text-xs text-[#5C615E] dark:text-[#A4A9A5] whitespace-nowrap shrink-0"
                title="Đang sử dụng ngoại tuyến"
                aria-label="Đang sử dụng ngoại tuyến"
              >
                <WifiOff className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Offline</span>
              </span>
            )}
            <button
              type="button"
              onClick={onCreateRecipe}
              className="min-h-[38px] px-2.5 sm:px-3 py-1.5 rounded-xl bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5 shrink-0" />
              <span>Thêm mới</span>
            </button>
          </div>
        </header>

        <main className="flex-1 w-full min-w-0 max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6 pb-24 lg:pb-10">
          <PwaUpdateBanner hasUnsavedDrafts={hasUnsavedDrafts} />
          {children}
        </main>
      </div>

      {/* Mobile Fixed Bottom Navigation (5 items, <= 64px + safe area) */}
      <nav
        aria-label="Thanh điều hướng dưới màn hình"
        className="no-print lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 dark:bg-[#1A1D1B]/95 backdrop-blur-md border-t border-[#E6E4DD] dark:border-[#2A2F2C] pb-safe"
      >
        <div className="grid grid-cols-5 h-15">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`min-h-[44px] flex flex-col items-center justify-center gap-1 px-1 transition-colors ${
                  isActive
                    ? 'text-[#2F5D50] dark:text-[#7AC4AE]'
                    : 'text-[#5C615E] dark:text-[#A4A9A5]'
                }`}
              >
                <Icon className="w-5 h-5" strokeWidth={isActive ? 2.2 : 1.75} />
                <span className="text-[10px] font-medium leading-none tracking-tight whitespace-nowrap truncate max-w-full">
                  {item.shortLabel}
                </span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
