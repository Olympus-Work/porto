import React, { useState } from 'react';
import { useStore } from '../store/useStore';
import { usePortfolios, useAssets, useTransactions } from '../hooks/useApi';
import { useTranslation } from '../hooks/useTranslation';
import { apiErrorMessage } from '../api/apiError';
import { localYmd } from '../utils/date';

// Removed CG_ID_MAP

const formatInputWithCommas = (val: string, minDecimals = 0, maxDecimals = 8) => {
  if (val === '') return '';
  const hasDollar = val.trim().startsWith('$');
  const clean = val.replace(/[$,]/g, '');
  const parts = clean.split('.');
  
  if (parts[0]) {
    const num = Number(parts[0]);
    if (!isNaN(num)) {
      parts[0] = num.toLocaleString('en-US');
    }
  }
  
  let decimalPart = parts[1] || '';
  if (minDecimals > 0) {
    while (decimalPart.length < minDecimals) {
      decimalPart += '0';
    }
  }
  if (decimalPart.length > maxDecimals) {
    decimalPart = decimalPart.slice(0, maxDecimals);
  }
  
  let formatted = parts[0];
  if (decimalPart || clean.includes('.')) {
    formatted = parts[0] + '.' + decimalPart;
  }
  return hasDollar ? '$' + formatted : formatted;
};

export const AssetModal: React.FC = () => {
  const { modals, activeAssetId } = useStore();
  const { data: assets = [] } = useAssets();
  if (!modals.asset) return null;
  // Mount a fresh form per open (and per edited asset) so it starts from its
  // initial values. Keying on the found asset also re-mounts once assets load.
  const editing = activeAssetId ? assets.find((a) => a.id === activeAssetId) : undefined;
  return <AssetModalForm key={editing?.id ?? 'new'} />;
};

const AssetModalForm: React.FC = () => {
  const { closeModal, activePortfolioId, activeAssetId, openModal } = useStore();
  const { data: portfolios = [] } = usePortfolios();
  const { data: assets = [], createAsset, updateAsset } = useAssets();
  const { createTransaction } = useTransactions();
  const { t, language } = useTranslation();

  // Edit mode: an asset id is active. Only name + manualPrice (NAV) are editable; the rest is locked.
  const editing = activeAssetId ? assets.find((a) => a.id === activeAssetId) : undefined;
  const isEdit = !!editing;

  // Basic Fields (prefilled from the asset being edited)
  const [portfolioId, setPortfolioId] = useState(() => editing?.portfolioId ?? activePortfolioId ?? '');
  // Until the user picks one, fall back to the first portfolio (it may load after the modal opens).
  const selectedPortfolioId = portfolioId || portfolios[0]?.id || '';
  const [type, setType] = useState<'crypto' | 'th' | 'us' | 'fund' | 'deposit'>(() => editing?.type ?? 'crypto');
  const [symbol, setSymbol] = useState(() => editing?.symbol ?? '');
  const [name, setName] = useState(() =>
    editing?.name && editing.name !== editing.symbol ? editing.name : '',
  );
  const [nav, setNav] = useState(() => (editing?.manualPrice != null ? String(editing.manualPrice) : ''));
  // Native currency the asset is denominated in (stored on the asset; transactions are stored in this currency).
  const [assetCcy, setAssetCcy] = useState<'THB' | 'USD'>(() => editing?.currency ?? 'USD');
  // Position direction: long (buy-to-open) or short (sell-to-open)
  const [direction, setDirection] = useState<'long' | 'short'>(() => editing?.direction || 'long');

  // Opening Transaction Fields
  const [oQty, setOQty] = useState('');
  const [oPrice, setOPrice] = useState('');
  const [oFee, setOFee] = useState('');
  const [oDate, setODate] = useState(() => localYmd());

  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [focusedField, setFocusedField] = useState<string | null>(null);


  const handleTypeChange = (newType: typeof type) => {
    setType(newType);
    setError(null);
    // Sensible default native currency per type; user can still override (th/us follow the Yahoo listing currency).
    setAssetCcy(newType === 'th' || newType === 'fund' || newType === 'deposit' ? 'THB' : 'USD');
    // Force long for fund/deposit types (short doesn't make sense for them)
    if (newType === 'fund' || newType === 'deposit') {
      setDirection('long');
    }
    if (newType === 'deposit') {
      setOPrice('1');
      setOFee('0');
    } else {
      setOPrice('');
      setOFee('');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    // Edit mode: update only name + manualPrice (NAV). No transaction, no immutable fields.
    if (isEdit && editing) {
      setLoading(true);
      try {
        await updateAsset.mutateAsync({
          id: editing.id,
          name: name.trim(),
          manualPrice:
            editing.type === 'fund' && nav ? Number.parseFloat(nav.replace(/[$,]/g, '')) : undefined,
        });
        closeModal('asset');
      } catch (err) {
        setError(apiErrorMessage(err, t('common.error')));
      } finally {
        setLoading(false);
      }
      return;
    }

    const trimSymbol = symbol.trim();
    if (!selectedPortfolioId) {
      setError(
        language === 'th'
          ? 'กรุณาเลือกพอร์ตการลงทุนก่อน — หากยังไม่มีให้สร้างพอร์ตก่อน'
          : 'Please select a portfolio first - if you do not have one, please create it first.'
      );
      return;
    }
    if (!trimSymbol) {
      setError(language === 'th' ? 'กรุณากรอก Symbol' : 'Please enter symbol');
      return;
    }

    // No additional validation needed for crypto symbol beyond not being empty

    // Prepare variables
    const yahooSymbol = type === 'th' ? `${trimSymbol}.BK` : type === 'us' ? trimSymbol : undefined;

    // All inputs are entered directly in the asset's native currency (assetCcy); stored as-is.
    const manualPrice = type === 'fund' && nav ? Number.parseFloat(nav.replace(/[$,]/g, '')) : undefined;

    // Validate opening buy details if filled
    const qty = parseFloat(oQty);
    const pr = type === 'deposit' ? 1 : parseFloat(oPrice.replace(/[$,]/g, ''));
    const fe = type === 'deposit' ? 0 : parseFloat((oFee || '0').replace(/[$,]/g, ''));

    const hasOpeningTransaction = oQty.trim() !== '';
    if (hasOpeningTransaction) {
      if (isNaN(qty) || qty <= 0) {
        setError(
          language === 'th'
            ? 'กรุณากรอกจำนวนเริ่มต้นให้ถูกต้อง (> 0)'
            : 'Please enter a valid starting quantity (> 0)'
        );
        return;
      }
      if (type !== 'deposit' && (isNaN(pr) || pr <= 0)) {
        setError(
          language === 'th'
            ? 'กรุณากรอกราคาเริ่มต้นให้ถูกต้อง (> 0)'
            : 'Please enter a valid starting price (> 0)'
        );
        return;
      }
      if (type !== 'deposit' && (isNaN(fe) || fe < 0)) {
        setError(
          language === 'th'
            ? 'กรุณากรอกค่าธรรมเนียมให้ถูกต้อง (>= 0)'
            : 'Please enter a valid fee (>= 0)'
        );
        return;
      }
    }

    setLoading(true);
    try {
      // 1. Create asset
      const createdAsset = await createAsset.mutateAsync({
        portfolioId: selectedPortfolioId,
        type,
        symbol: trimSymbol.toUpperCase(),
        name: name.trim(),
        currency: assetCcy,
        direction,
        yahooSymbol,
        manualPrice,
      });

      // 2. Handle opening transaction
      if (hasOpeningTransaction) {
        await createTransaction.mutateAsync({
          assetId: createdAsset.id,
          side: type === 'deposit' ? 'deposit' : (direction === 'short' ? 'sell' : 'buy'),
          quantity: qty,
          price: pr,
          fee: fe,
          date: oDate,
        });
        closeModal('asset');
      } else {
        // Redirect to new transaction modal prefilled
        closeModal('asset');
        setTimeout(() => {
          openModal('tx', { assetId: createdAsset.id });
        }, 150);
      }
    } catch (err) {
      setError(apiErrorMessage(err, t('common.error')));
    } finally {
      setLoading(false);
    }
  };

  const symbolPlaceholder = () => {
    switch (type) {
      case 'th':
        return language === 'th' ? 'เช่น PTT, AOT, CPALL' : 'e.g. PTT, AOT, CPALL';
      case 'us':
        return language === 'th' ? 'เช่น AAPL, NVDA, VOO' : 'e.g. AAPL, NVDA, VOO';
      case 'fund':
        return language === 'th' ? 'เช่น K-CHANGE-A(A)' : 'e.g. K-CHANGE-A(A)';
      case 'deposit':
        return language === 'th' ? 'เช่น บัญชีออมทรัพย์ SCB' : 'e.g. SCB Savings Account';
      default:
        return language === 'th' ? 'เช่น BTCUSDT, ETHUSDT' : 'e.g. BTCUSDT, ETHUSDT';
    }
  };

  const isDep = type === 'deposit';
  const cleanOPrice = oPrice.replace(/[$,]/g, '');
  const cleanOFee = oFee.replace(/[$,]/g, '');
  const oTotal = (parseFloat(oQty) || 0) * (isDep ? 1 : (parseFloat(cleanOPrice) || 0)) + (isDep ? 0 : (parseFloat(cleanOFee) || 0));
  const totalSpentFmt = (assetCcy === 'USD' ? '$' : '฿') + oTotal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  return (
    <div
      onClick={() => closeModal('asset')}
      className="fixed inset-0 z-[100] flex items-center justify-center p-5"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-surface rounded-[24px] py-[26px] px-[28px] w-full max-w-[440px] max-h-[88vh] overflow-y-auto shadow-2xl relative"
      >
        <h3 className="text-[18px] font-bold text-dark mb-[18px]">
          {isEdit
            ? (language === 'th' ? 'แก้ไขสินทรัพย์' : 'Edit Asset')
            : t('modals.asset.createTitle')}
        </h3>

        <form onSubmit={handleSubmit} className="flex flex-col gap-[14px]">
          {/* Portfolio Select */}
          <div>
            <label className="block text-[12.5px] font-semibold text-muted mb-[6px]">{t('modals.asset.portLabel')}</label>
            <select
              value={selectedPortfolioId}
              onChange={(e) => setPortfolioId(e.target.value)}
              disabled={isEdit}
              className="w-full py-[10px] px-[14px] rounded-[12px] border border-inputBorder bg-white text-[14px] text-dark focus:outline-hidden focus:border-terracotta transition-colors outline-hidden cursor-pointer shadow-xs disabled:opacity-60 disabled:cursor-not-allowed"
              id="select-asset-port"
            >
              {portfolios.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          {/* Type Select */}
          <div>
            <label className="block text-[12.5px] font-semibold text-muted mb-[6px]">{t('modals.asset.typeLabel')}</label>
            <select
              value={type}
              onChange={(e) => handleTypeChange(e.target.value as typeof type)}
              disabled={isEdit}
              className="w-full py-[10px] px-[14px] rounded-[12px] border border-inputBorder bg-white text-[14px] text-dark focus:outline-hidden focus:border-terracotta transition-colors outline-hidden cursor-pointer shadow-xs disabled:opacity-60 disabled:cursor-not-allowed"
              id="select-asset-type"
            >
              <option value="crypto">{language === 'th' ? 'Crypto (ราคาจาก CoinGecko)' : 'Crypto (Price from CoinGecko)'}</option>
              <option value="th">{language === 'th' ? 'หุ้นไทย (ราคาจาก Yahoo — .BK)' : 'Thai Stocks (Price from Yahoo — .BK)'}</option>
              <option value="us">{language === 'th' ? 'หุ้น / ETF สหรัฐ (ราคาจาก Yahoo)' : 'US Stocks / ETFs (Price from Yahoo)'}</option>
              <option value="fund">{language === 'th' ? 'กองทุนรวม (NAV อัตโนมัติ)' : 'Mutual Funds (auto NAV)'}</option>
              <option value="deposit">{language === 'th' ? 'เงินฝาก / เงินสด' : 'Cash / Deposits'}</option>
            </select>
          </div>

          {/* Native Currency */}
          <div>
            <label className="block text-[12.5px] font-semibold text-muted mb-[6px]">
              {language === 'th' ? 'สกุลเงินของสินทรัพย์' : 'Asset Currency'}
            </label>
            <div className="flex gap-2">
              {(['THB', 'USD'] as const).map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => !isEdit && setAssetCcy(c)}
                  disabled={isEdit}
                  className={`flex-1 py-[9px] rounded-[12px] border font-bold text-[13.5px] text-center transition-colors disabled:cursor-not-allowed ${
                    assetCcy === c
                      ? 'bg-terracotta border-terracotta text-white'
                      : 'bg-white border-inputBorder text-muted hover:bg-surface'
                  } ${isEdit ? 'opacity-60' : 'cursor-pointer'}`}
                  id={`btn-asset-ccy-${c.toLowerCase()}`}
                >
                  {c === 'THB' ? '฿ THB' : '$ USD'}
                </button>
              ))}
            </div>
            {(type === 'th' || type === 'us') && (
              <p className="text-[11.5px] text-muted mt-[6px] leading-snug">
                {language === 'th'
                  ? 'ราคาหุ้นดึงจาก Yahoo ตามสกุลของตลาด — ควรตั้งให้ตรง (หุ้นไทย = THB, หุ้นสหรัฐ = USD)'
                  : 'Stock prices come from Yahoo in the listing currency — keep this matched (Thai = THB, US = USD)'}
              </p>
            )}
          </div>

          {/* Direction Toggle (only for crypto/th/us) */}
          {!isEdit && (type === 'crypto' || type === 'th' || type === 'us') && (
            <div>
              <label className="block text-[12.5px] font-semibold text-muted mb-[6px]">
                {language === 'th' ? 'ทิศทาง' : 'Direction'}
              </label>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setDirection('long')}
                  className={`flex-1 py-[9px] rounded-[12px] border font-bold text-[13.5px] text-center transition-colors cursor-pointer ${
                    direction === 'long'
                      ? 'bg-terracotta border-terracotta text-white'
                      : 'bg-white border-inputBorder text-muted hover:bg-surface'
                  }`}
                  id="btn-asset-dir-long"
                >
                  ▲ Long
                </button>
                <button
                  type="button"
                  onClick={() => setDirection('short')}
                  className={`flex-1 py-[9px] rounded-[12px] border font-bold text-[13.5px] text-center transition-colors cursor-pointer ${
                    direction === 'short'
                      ? 'bg-negative-text border-negative-text text-white'
                      : 'bg-white border-inputBorder text-muted hover:bg-surface'
                  }`}
                  id="btn-asset-dir-short"
                >
                  ▼ Short
                </button>
              </div>
              {direction === 'short' && (
                <p className="text-[11.5px] text-muted mt-[6px] leading-snug">
                  {language === 'th'
                    ? 'Short position — รายการซื้อ/ขายจะกลับทิศ (ขายเปิด/ซื้อปิด) และกำไรเมื่อราคาลดลง'
                    : 'Short position — transactions are reversed (Sell to Open / Buy to Cover) and profit when price drops'}
                </p>
              )}
            </div>
          )}
          {isEdit && editing && (editing.direction || 'long') === 'short' && (
            <div className="flex items-center gap-2 px-3 py-2 bg-negative-bg rounded-[12px]">
              <span className="text-[12px] font-bold text-negative-text">▼ SHORT</span>
              <span className="text-[11.5px] text-lossD font-medium">
                {language === 'th' ? 'ไม่สามารถเปลี่ยนทิศทางหลังสร้างแล้ว' : 'Direction cannot be changed after creation'}
              </span>
            </div>
          )}

          {/* Symbol */}
          <div>
            <label className="block text-[12.5px] font-semibold text-muted mb-[6px]">{t('modals.asset.symbolLabel')}</label>
            <input
              type="text"
              placeholder={symbolPlaceholder()}
              value={symbol}
              onChange={(e) => setSymbol(e.target.value)}
              disabled={isEdit}
              className="w-full py-[10px] px-[14px] rounded-[12px] border border-inputBorder bg-white text-[14px] text-dark focus:outline-hidden focus:border-terracotta transition-colors shadow-xs disabled:opacity-60 disabled:cursor-not-allowed"
              id="input-asset-symbol"
            />
          </div>

          {/* Name */}
          <div>
            <label className="block text-[12.5px] font-semibold text-muted mb-[6px]">{language === 'th' ? 'ชื่อ (ไม่บังคับ)' : 'Name (Optional)'}</label>
            <input
              type="text"
              placeholder={language === 'th' ? 'เช่น Bitcoin, ปตท.' : 'e.g. Bitcoin, PTT'}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full py-[10px] px-[14px] rounded-[12px] border border-inputBorder bg-white text-[14px] text-dark focus:outline-hidden focus:border-terracotta transition-colors shadow-xs"
              id="input-asset-name"
            />
          </div>

          {/* Crypto CoinGecko ID Removed */}

          {/* Fund NAV */}
          {type === 'fund' && (
            <div>
              <label className="block text-[12.5px] font-semibold text-muted mb-[6px]">
                {language === 'th' ? `NAV เริ่มต้น (${assetCcy === 'USD' ? '$' : '฿'}/หน่วย)` : `Initial NAV (${assetCcy === 'USD' ? '$' : '฿'}/Unit)`}
              </label>
              <input
                type="text"
                placeholder="0.00"
                value={focusedField === 'nav' ? nav : formatInputWithCommas(nav, 2, 8)}
                onChange={(e) => setNav(e.target.value.replace(/,/g, ''))}
                onFocus={() => setFocusedField('nav')}
                onBlur={() => setFocusedField(null)}
                className="w-full py-[10px] px-[14px] rounded-[12px] border border-inputBorder bg-white text-[14px] text-dark focus:outline-hidden focus:border-terracotta transition-colors shadow-xs"
                id="input-asset-nav"
              />
              <p className="text-[11.5px] text-muted mt-[6px]">{language === 'th' ? 'ดึง NAV จาก Finnomena ตามชื่อย่อกองทุน ค่านี้ใช้เมื่อดึงไม่ได้' : 'NAV is fetched from Finnomena by fund code; this value is used when that fails.'}</p>
            </div>
          )}

          {/* Optional Initial Transaction (create only) */}
          {!isEdit && (
          <div className="border-t border-dashed border-inputBorder pt-4 mt-0.5 mb-3.5">
            <div className="text-[13px] font-bold text-chipBg-text mb-2.5">
              {language === 'th' ? (
                <>{direction === 'short' ? 'รายการ Short เริ่มต้น' : 'รายการซื้อเริ่มต้น'} <span className="font-medium text-faint">(ไม่บังคับ — บันทึกยอดที่ถืออยู่ตอนนี้)</span></>
              ) : (
                <>{direction === 'short' ? 'Opening Short' : 'Opening Buy'} <span className="font-medium text-faint">(Optional — record current holdings)</span></>
              )}
            </div>
            
            <div className="grid grid-cols-2 gap-3.5">
              <div>
                <label className="block text-[12px] font-semibold text-muted mb-[5px]">
                  {isDep ? (language === 'th' ? `จำนวนเงินเริ่มต้น (${assetCcy === 'USD' ? '$' : '฿'})` : `Initial Balance (${assetCcy === 'USD' ? '$' : '฿'})`) : (language === 'th' ? 'จำนวน' : 'Quantity')}
                </label>
                <input
                  type="number"
                  placeholder="0.00"
                  step="any"
                  value={oQty}
                  onChange={(e) => setOQty(e.target.value)}
                  className="w-full py-[10px] px-[14px] rounded-[12px] border border-inputBorder bg-white text-[14px] text-dark focus:outline-hidden focus:border-terracotta transition-colors shadow-xs"
                  id="input-opening-qty"
                />
              </div>

              <div>
                <label className="block text-[12px] font-semibold text-muted mb-[5px]">{t('transactions.colDate')}</label>
                <input
                  type="date"
                  value={oDate}
                  onChange={(e) => setODate(e.target.value)}
                  className="w-full py-[10px] px-[14px] rounded-[12px] border border-inputBorder bg-white text-[14px] text-dark focus:outline-hidden focus:border-terracotta transition-colors cursor-pointer shadow-xs"
                  id="input-opening-date"
                />
              </div>
            </div>

            {!isDep && oQty.trim() !== '' && (
              <div className="grid grid-cols-2 gap-3.5 mt-3">
                <div>
                  <label className="block text-[12px] font-semibold text-muted mb-[5px]">
                    {language === 'th' ? `ราคาต่อหน่วย (${assetCcy === 'USD' ? '$' : '฿'})` : `Price per Unit (${assetCcy === 'USD' ? '$' : '฿'})`}
                  </label>
                  <input
                    type="text"
                    placeholder="0.00"
                    value={focusedField === 'oPrice' ? oPrice : formatInputWithCommas(oPrice, 2, 8)}
                    onChange={(e) => setOPrice(e.target.value.replace(/,/g, ''))}
                    onFocus={() => setFocusedField('oPrice')}
                    onBlur={() => setFocusedField(null)}
                    className="w-full py-[10px] px-[14px] rounded-[12px] border border-inputBorder bg-white text-[14px] text-dark focus:outline-hidden focus:border-terracotta transition-colors shadow-xs"
                    id="input-opening-price"
                  />
                </div>

                <div>
                  <label className="block text-[12px] font-semibold text-muted mb-[5px]">{language === 'th' ? 'ค่าธรรมเนียม' : 'Fee'}</label>
                  <input
                    type="text"
                    placeholder="0.00"
                    value={focusedField === 'oFee' ? oFee : formatInputWithCommas(oFee, 2, 8)}
                    onChange={(e) => setOFee(e.target.value.replace(/,/g, ''))}
                    onFocus={() => setFocusedField('oFee')}
                    onBlur={() => setFocusedField(null)}
                    className="w-full py-[10px] px-[14px] rounded-[12px] border border-inputBorder bg-white text-[14px] text-dark focus:outline-hidden focus:border-terracotta transition-colors shadow-xs"
                    id="input-opening-fee"
                  />
                </div>
              </div>
            )}

            {/* Live calculated spent */}
            {oQty.trim() !== '' && (
              <div className="flex items-center mt-3 p-[11px_16px] bg-chipBg rounded-[12px]">
                <span className="text-[12.5px] font-semibold text-chipBg-text">{language === 'th' ? 'มูลค่ารวม (Total spent)' : 'Total spent'}</span>
                <span className="ml-auto text-[16px] font-bold text-dark tabular-nums">{totalSpentFmt}</span>
              </div>
            )}
          </div>
          )}

          {error && (
            <div className="bg-negative-bg text-lossD text-xs px-4 py-2.5 rounded-xl border">
              {error}
            </div>
          )}

          {/* Actions */}
          <div className="flex gap-3 justify-end mt-6">
            <button
              type="button"
              onClick={() => closeModal('asset')}
              className="py-[9px] px-[18px] rounded-full bg-chipBg hover:bg-softH text-chipBg-text text-[13.5px] font-bold border-none cursor-pointer transition-colors"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              disabled={loading}
              className="py-[9px] px-[22px] rounded-full bg-terracotta hover:bg-terracotta-hover text-white text-[13.5px] font-bold border-none cursor-pointer transition-colors disabled:opacity-50"
              id="btn-submit-asset"
            >
              {loading ? t('common.loading') : t('common.save')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

