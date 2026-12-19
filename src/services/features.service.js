// ============================================================
// EventPass V2: src/services/features.service.js
// Client-side feature management service with caching and fail-closed logic
// ============================================================
import { supabase } from './supabase.js';

let _cachedFeatures = null;
let _cachedCountry = null;
let _subscribers = new Set();

export const FeatureService = {
  /**
   * Fetch active features for a given country context.
   * If countryIso is not provided, uses global feature settings.
   */
  async loadFeatures(countryIso = null, forceRefresh = false) {
    if (_cachedFeatures && _cachedCountry === countryIso && !forceRefresh) {
      return _cachedFeatures;
    }

    try {
      const { data, error } = await supabase.rpc('get_active_features', {
        p_country_iso: countryIso || null,
      });

      if (error) {
        console.warn('[FeatureService] Error loading features via RPC, falling back:', error.message);
        return this._loadFallbackFeatures();
      }

      _cachedFeatures = data || {};
      _cachedCountry = countryIso;
      this._notifySubscribers();
      return _cachedFeatures;
    } catch (err) {
      console.error('[FeatureService] Unexpected error loading features:', err);
      return this._loadFallbackFeatures();
    }
  },

  /**
   * Synchronous check against loaded feature cache.
   * Fail-closed: returns false for unknown optional features.
   */
  isEnabled(featureKey) {
    // Core features are always enabled
    if (featureKey === 'core_auth') return true;

    if (!_cachedFeatures) {
      // Fail closed for optional modules until loaded
      return false;
    }

    return Boolean(_cachedFeatures[featureKey]);
  },

  /**
   * Administrative method: retrieve all features with operational details.
   */
  async getFeaturesForAdmin() {
    const { data, error } = await supabase.rpc('get_platform_features_admin');
    if (error) throw error;
    return data || [];
  },

  /**
   * Administrative method: toggle feature globally.
   */
  async toggleFeature(featureKey, enabled, reason = null) {
    const { data, error } = await supabase.rpc('toggle_platform_feature', {
      p_feature_key: featureKey,
      p_enabled: Boolean(enabled),
      p_reason: reason || 'Toggled via Admin Control Center',
    });

    if (error) throw error;

    // Invalidate client cache
    await this.loadFeatures(_cachedCountry, true);
    return data;
  },

  /**
   * Administrative method: retrieve recent feature audit logs.
   */
  async getAuditLogs(limit = 50) {
    const { data, error } = await supabase
      .from('feature_audit_logs')
      .select('id, feature_key, action, previous_value, new_value, metadata, created_at, actor:actor_id(email)')
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) throw error;
    return data || [];
  },

  /**
   * Subscribe to feature updates.
   */
  subscribe(callback) {
    _subscribers.add(callback);
    return () => _subscribers.delete(callback);
  },

  _notifySubscribers() {
    for (const sub of _subscribers) {
      try {
        sub(_cachedFeatures);
      } catch (e) {
        console.error('[FeatureService] Subscriber error:', e);
      }
    }
  },

  _loadFallbackFeatures() {
    _cachedFeatures = {
      core_auth: true,
      marketplace: false,
      promo_codes: true,
      affiliate_program: false,
      reserved_seating: false,
      event_reviews: true,
      sms_notifications: false,
      whatsapp_notifications: false,
      certificates: true,
      offline_checkin: true,
      multi_currency: true,
    };
    return _cachedFeatures;
  },
};

export default FeatureService;
