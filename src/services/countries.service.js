// ============================================================
// EventPass V2: src/services/countries.service.js
// Pan-African country catalog and operational configuration
// ============================================================
import { supabase } from './supabase.js';

let _activeCountries = null;

export const CountryService = {
  /**
   * Fetch active countries available for event creation / registration.
   */
  async getActiveCountries(forceRefresh = false) {
    if (_activeCountries && !forceRefresh) {
      return _activeCountries;
    }

    try {
      const { data, error } = await supabase.rpc('get_active_countries');
      if (error) {
        console.warn('[CountryService] Error loading countries via RPC, falling back:', error.message);
        return this._getFallbackCountries();
      }

      _activeCountries = data || [];
      return _activeCountries;
    } catch (err) {
      console.error('[CountryService] Unexpected error:', err);
      return this._getFallbackCountries();
    }
  },

  /**
   * Administrative method: fetch all countries including inactive/beta/internal.
   */
  async getAllCountriesAdmin() {
    const { data, error } = await supabase
      .from('countries')
      .select('*')
      .order('name', { ascending: true });

    if (error) throw error;
    return data || [];
  },

  /**
   * Administrative method: update country activation status and operational flags.
   */
  async updateCountryStatus(isoCode, status, eventCreation, payments, organizerReg) {
    const { data, error } = await supabase.rpc('update_country_status', {
      p_iso_code: isoCode,
      p_status: status,
      p_event_creation: Boolean(eventCreation),
      p_payments: Boolean(payments),
      p_organizer_reg: Boolean(organizerReg),
    });

    if (error) throw error;
    await this.getActiveCountries(true);
    return data;
  },

  /**
   * Helper: Find country meta by 2-letter ISO code.
   */
  findByIso(isoCode) {
    if (!_activeCountries) return null;
    return _activeCountries.find(c => c.iso_code === isoCode.toUpperCase()) || null;
  },

  _getFallbackCountries() {
    _activeCountries = [
      { id: '1', iso_code: 'NG', iso_code_3: 'NGA', name: 'Nigeria', phone_code: '+234', currency_code: 'NGN', currency_symbol: '₦', timezone: 'Africa/Lagos', flag_emoji: '🇳🇬', status: 'active' },
      { id: '2', iso_code: 'GH', iso_code_3: 'GHA', name: 'Ghana', phone_code: '+233', currency_code: 'GHS', currency_symbol: 'GH₵', timezone: 'Africa/Accra', flag_emoji: '🇬🇭', status: 'beta' },
      { id: '3', iso_code: 'KE', iso_code_3: 'KEN', name: 'Kenya', phone_code: '+254', currency_code: 'KES', currency_symbol: 'KSh', timezone: 'Africa/Nairobi', flag_emoji: '🇰🇪', status: 'beta' },
      { id: '4', iso_code: 'ZA', iso_code_3: 'ZAF', name: 'South Africa', phone_code: '+27', currency_code: 'ZAR', currency_symbol: 'R', timezone: 'Africa/Johannesburg', flag_emoji: '🇿🇦', status: 'beta' },
    ];
    return _activeCountries;
  },
};

export default CountryService;
