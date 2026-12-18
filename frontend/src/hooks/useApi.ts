import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '../api/apiClient';

// --- Portfolios Hooks ---
export interface Portfolio {
  id: string;
  name: string;
  color: number;
}

export function usePortfolios() {
  const queryClient = useQueryClient();

  const query = useQuery<Portfolio[]>({
    queryKey: ['portfolios'],
    queryFn: async () => {
      const res = await apiClient.get('/portfolios');
      return res.data;
    },
  });

  const createMutation = useMutation({
    mutationFn: async (data: { name: string; color?: number }) => {
      const res = await apiClient.post('/portfolios', data);
      return res.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['portfolios'] });
    },
  });

  const updateMutation = useMutation({
    mutationFn: async ({ id, ...data }: { id: string; name?: string; color?: number }) => {
      const res = await apiClient.patch(`/portfolios/${id}`, data);
      return res.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['portfolios'] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const res = await apiClient.delete(`/portfolios/${id}`);
      return res.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['portfolios'] });
    },
  });

  const reorderMutation = useMutation({
    mutationFn: async (orderedIds: string[]) => {
      const res = await apiClient.patch('/portfolios/reorder', { orderedIds });
      return res.data;
    },
    onMutate: async (orderedIds) => {
      await queryClient.cancelQueries({ queryKey: ['portfolios'] });
      const prev = queryClient.getQueryData<Portfolio[]>(['portfolios']);
      if (prev) {
        const ordered = orderedIds
          .map((id) => prev.find((p) => p.id === id))
          .filter(Boolean) as Portfolio[];
        queryClient.setQueryData(['portfolios'], ordered);
      }
      return { prev };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(['portfolios'], ctx.prev);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['portfolios'] });
    },
  });

  return { ...query, createPortfolio: createMutation, updatePortfolio: updateMutation, deletePortfolio: deleteMutation, reorderPortfolios: reorderMutation };
}

// --- Assets Hooks ---
export interface PositionSummary {
  quantity: number;
  avgCost: number;
  totalCost: number;
  realizedPnl: number;
  direction: 'long' | 'short';
}

export interface Asset {
  id: string;
  portfolioId: string;
  type: 'crypto' | 'th' | 'us' | 'fund' | 'deposit';
  symbol: string;
  name: string;
  currency: 'THB' | 'USD';
  direction?: 'long' | 'short';
  yahooSymbol: string | null;
  manualPrice: number | null;
  sortOrder?: number;
  portfolio?: Portfolio;
  currentPrice?: number;
  change24h?: number;
  position?: PositionSummary;
}

export function useAssets() {
  const queryClient = useQueryClient();

  const query = useQuery<Asset[]>({
    queryKey: ['assets'],
    queryFn: async () => {
      const res = await apiClient.get('/assets');
      return res.data;
    },
  });

  const createMutation = useMutation({
    mutationFn: async (data: {
      portfolioId: string;
      type: 'crypto' | 'th' | 'us' | 'fund' | 'deposit';
      symbol: string;
      name?: string;
      currency: 'THB' | 'USD';
      direction?: 'long' | 'short';
      yahooSymbol?: string;
      manualPrice?: number;
    }) => {
      const res = await apiClient.post('/assets', data);
      return res.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['assets'] });
      queryClient.invalidateQueries({ queryKey: ['net-worth-summary'] });
      queryClient.invalidateQueries({ queryKey: ['transactions'] });
      queryClient.invalidateQueries({ queryKey: ['net-worth-savings'] });
    },
  });

  const updateMutation = useMutation({
    mutationFn: async ({ id, ...data }: { id: string; name?: string; manualPrice?: number }) => {
      const res = await apiClient.patch(`/assets/${id}`, data);
      return res.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['assets'] });
      queryClient.invalidateQueries({ queryKey: ['net-worth-summary'] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const res = await apiClient.delete(`/assets/${id}`);
      return res.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['assets'] });
      queryClient.invalidateQueries({ queryKey: ['net-worth-summary'] });
      queryClient.invalidateQueries({ queryKey: ['transactions'] });
      queryClient.invalidateQueries({ queryKey: ['net-worth-savings'] });
    },
  });

  const reorderMutation = useMutation({
    mutationFn: async (orderedIds: string[]) => {
      const res = await apiClient.patch('/assets/reorder', { orderedIds });
      return res.data;
    },
    onMutate: async (orderedIds) => {
      await queryClient.cancelQueries({ queryKey: ['assets'] });
      const prev = queryClient.getQueryData<Asset[]>(['assets']);
      if (prev) {
        const reorderedSet = new Set(orderedIds);
        const reordered = orderedIds
          .map((id) => prev.find((a) => a.id === id))
          .filter(Boolean) as Asset[];
        const rest = prev.filter((a) => !reorderedSet.has(a.id));
        queryClient.setQueryData(['assets'], [...reordered, ...rest]);
      }
      return { prev };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(['assets'], ctx.prev);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['assets'] });
    },
  });

  return {
    ...query,
    createAsset: createMutation,
    updateAsset: updateMutation,
    deleteAsset: deleteMutation,
    reorderAssets: reorderMutation,
  };
}

// --- Transactions Hooks ---
export interface Transaction {
  id: string;
  assetId: string;
  side: 'buy' | 'sell' | 'deposit' | 'withdraw';
  quantity: number;
  price: number;
  fee: number;
  date: string;
  createdAt?: string;
  asset?: Asset;
}

export function useTransactions() {
  const queryClient = useQueryClient();

  const query = useQuery<Transaction[]>({
    queryKey: ['transactions'],
    queryFn: async () => {
      const res = await apiClient.get('/transactions');
      return res.data;
    },
  });

  const createMutation = useMutation({
    mutationFn: async (data: {
      assetId: string;
      side: 'buy' | 'sell' | 'deposit' | 'withdraw';
      quantity: number;
      price?: number;
      fee?: number;
      date?: string;
    }) => {
      const res = await apiClient.post('/transactions', data);
      return res.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['transactions'] });
      queryClient.invalidateQueries({ queryKey: ['net-worth-savings'] });
      queryClient.invalidateQueries({ queryKey: ['assets'] });
      queryClient.invalidateQueries({ queryKey: ['net-worth-summary'] });
    },
  });

  const updateMutation = useMutation({
    mutationFn: async ({ id, ...data }: {
      id: string;
      assetId: string;
      side: 'buy' | 'sell' | 'deposit' | 'withdraw';
      quantity: number;
      price?: number;
      fee?: number;
      date?: string;
    }) => {
      const res = await apiClient.put(`/transactions/${id}`, data);
      return res.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['transactions'] });
      queryClient.invalidateQueries({ queryKey: ['net-worth-savings'] });
      queryClient.invalidateQueries({ queryKey: ['assets'] });
      queryClient.invalidateQueries({ queryKey: ['net-worth-summary'] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const res = await apiClient.delete(`/transactions/${id}`);
      return res.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['transactions'] });
      queryClient.invalidateQueries({ queryKey: ['net-worth-savings'] });
      queryClient.invalidateQueries({ queryKey: ['assets'] });
      queryClient.invalidateQueries({ queryKey: ['net-worth-summary'] });
    },
  });

  return {
    ...query,
    createTransaction: createMutation,
    updateTransaction: updateMutation,
    deleteTransaction: deleteMutation,
  };
}

// --- Liabilities Hooks ---
export interface Liability {
  id: string;
  name: string;
  amount: number;
  currency: 'THB' | 'USD';
}

export function useLiabilities() {
  const queryClient = useQueryClient();

  const query = useQuery<Liability[]>({
    queryKey: ['liabilities'],
    queryFn: async () => {
      const res = await apiClient.get('/liabilities');
      return res.data;
    },
  });

  const createMutation = useMutation({
    mutationFn: async (data: { name: string; amount: number; currency: 'THB' | 'USD' }) => {
      const res = await apiClient.post('/liabilities', data);
      return res.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['liabilities'] });
      queryClient.invalidateQueries({ queryKey: ['net-worth-summary'] });
    },
  });

  const updateMutation = useMutation({
    mutationFn: async ({ id, ...data }: { id: string; name?: string; amount?: number; currency?: 'THB' | 'USD' }) => {
      const res = await apiClient.patch(`/liabilities/${id}`, data);
      return res.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['liabilities'] });
      queryClient.invalidateQueries({ queryKey: ['net-worth-summary'] });
    },
  });

  const adjustMutation = useMutation({
    mutationFn: async ({ id, type, amount, date }: { id: string; type: 'pay' | 'add'; amount: number; date: string }) => {
      const res = await apiClient.post(`/liabilities/${id}/transactions`, { type, amount, date });
      return res.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['liabilities'] });
      queryClient.invalidateQueries({ queryKey: ['liability-transactions'] });
      queryClient.invalidateQueries({ queryKey: ['net-worth-summary'] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const res = await apiClient.delete(`/liabilities/${id}`);
      return res.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['liabilities'] });
      queryClient.invalidateQueries({ queryKey: ['net-worth-summary'] });
    },
  });

  return {
    ...query,
    createLiability: createMutation,
    updateLiability: updateMutation,
    adjustLiability: adjustMutation,
    deleteLiability: deleteMutation,
  };
}

export interface LiabilityTransaction {
  id: string;
  liabilityId: string;
  type: 'pay' | 'add';
  amount: number;
  date: string;
  createdAt?: string;
  liability?: { id: string; name: string; currency: 'THB' | 'USD' };
}

export function useLiabilityTransactions() {
  return useQuery<LiabilityTransaction[]>({
    queryKey: ['liability-transactions'],
    queryFn: async () => {
      const res = await apiClient.get('/liabilities/transactions');
      return res.data;
    },
  });
}

// --- Net Worth Summary & History Hooks ---
export interface NetWorthSummary {
  totalAssetsThb: number;
  totalLiabilitiesThb: number;
  netWorthThb: number;
  todayPlThb: number;
  totalCostThb: number;
  fx: number;
}

// THB per USD from the net-worth summary.
// shortcut: falls back to a fixed 35.84 while the summary loads or when it fails, so USD/THB
// conversions are approximate then; upgrade by showing "—" until a real rate arrives.
export const FALLBACK_FX = 35.84;
export const fxOf = (summary?: Pick<NetWorthSummary, 'fx'>): number => summary?.fx || FALLBACK_FX;

export interface NetWorthHistoryItem {
  id: string;
  date: string;
  totalAssetsThb: number;
  totalLiabilitiesThb: number;
  netWorthThb: number;
  fxRate?: number | null;
}

export function useNetWorth(days?: number) {
  const queryClient = useQueryClient();

  const summaryQuery = useQuery<NetWorthSummary>({
    queryKey: ['net-worth-summary'],
    queryFn: async () => {
      const res = await apiClient.get('/net-worth/summary');
      return res.data;
    },
  });

  const historyQuery = useQuery<NetWorthHistoryItem[]>({
    queryKey: ['net-worth-history', days],
    queryFn: async () => {
      const res = await apiClient.get('/net-worth/history', {
        params: days ? { days } : {},
      });
      return res.data;
    },
  });

  const snapshotMutation = useMutation({
    mutationFn: async () => {
      const res = await apiClient.post('/net-worth/snapshot');
      return res.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['net-worth-history'] });
      // The savings % uses snapshots as its denominator.
      queryClient.invalidateQueries({ queryKey: ['net-worth-savings'] });
    },
  });

  return {
    summary: summaryQuery,
    history: historyQuery,
    takeSnapshot: snapshotMutation,
  };
}

// --- Savings Rate Hook ---
export type SavingsPeriod = 'month' | 'quarter' | 'year';

export interface SavingsRateRow {
  period: string;
  start: string;
  end: string;
  inflowThb: number;
  outflowThb: number;
  netSavingsThb: number;
  netSavingsUsd: number;
  startValueThb: number | null;
  startValueDate: string | null;
  pctOfStart: number | null;
  isPartial: boolean;
}

export function useSavingsRate(period: SavingsPeriod) {
  return useQuery<SavingsRateRow[]>({
    queryKey: ['net-worth-savings', period],
    queryFn: async () => {
      const res = await apiClient.get('/net-worth/savings', { params: { period } });
      return res.data;
    },
  });
}

// --- Historical Prices Hook for Chart Modal ---
export interface ChartDatapoint {
  t: number; // timestamp
  p: number; // price
}

export function usePriceHistory(asset: Asset | null, range: string) {
  return useQuery<ChartDatapoint[]>({
    queryKey: ['price-history', asset?.id, range],
    enabled: !!asset && (asset.type === 'crypto' || asset.type === 'th' || asset.type === 'us'),
    queryFn: async () => {
      if (!asset) return [];
      if (asset.type === 'crypto') {
        const days = range === '7D' ? 7 : range === '1M' ? 30 : range === '3M' ? 90 : 365;
        // symbol is the Binance base (BTC); prices come back in the asset's own currency.
        const res = await apiClient.get(`/prices/crypto/${encodeURIComponent(asset.symbol)}/history`, {
          params: { days, currency: asset.currency },
        });
        return (res.data.prices || []).map((p: [number, number]) => ({ t: p[0], p: p[1] }));
      } else {
        const sym = asset.yahooSymbol || asset.symbol;
        const res = await apiClient.get(`/prices/stock/${sym}/history`, {
          params: { range },
        });
        return res.data;
      }
    },
  });
}

export function useAuthConfig() {
  return useQuery<{ enableDemo: boolean; enableRegister: boolean }>({
    queryKey: ['auth-config'],
    queryFn: async () => {
      const res = await apiClient.get('/auth/config');
      return res.data;
    },
  });
}

// --- API Tokens Hooks ---
export interface ApiTokenInfo {
  id: string;
  name: string;
  prefix: string;
  scope: string;
  lastUsedAt: string | null;
  createdAt: string;
}

export function useApiTokens() {
  const queryClient = useQueryClient();

  const query = useQuery<ApiTokenInfo[]>({
    queryKey: ['api-tokens'],
    queryFn: async () => {
      const res = await apiClient.get('/api-tokens');
      return res.data;
    },
  });

  const createMutation = useMutation({
    mutationFn: async (data: { name: string }) => {
      const res = await apiClient.post('/api-tokens', data);
      return res.data as ApiTokenInfo & { token: string };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['api-tokens'] });
    },
  });

  const revokeMutation = useMutation({
    mutationFn: async (id: string) => {
      await apiClient.delete(`/api-tokens/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['api-tokens'] });
    },
  });

  return {
    tokens: query.data ?? [],
    isLoading: query.isLoading,
    createToken: createMutation.mutateAsync,
    revokeToken: revokeMutation.mutateAsync,
    isCreating: createMutation.isPending,
  };
}
