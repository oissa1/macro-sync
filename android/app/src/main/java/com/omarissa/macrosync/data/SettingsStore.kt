package com.omarissa.macrosync.data

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

class SettingsStore(context: Context) {

    private val prefs: SharedPreferences = createPreferences(context.applicationContext)

    var serverUrl: String
        get() = prefs.getString(KEY_SERVER_URL, "") ?: ""
        set(value) {
            prefs.edit().putString(KEY_SERVER_URL, normalizeServerUrl(value)).apply()
        }

    var deviceSyncToken: String
        get() = prefs.getString(KEY_DEVICE_TOKEN, "") ?: ""
        set(value) {
            prefs.edit().putString(KEY_DEVICE_TOKEN, value.trim()).apply()
        }

    var backgroundSyncEnabled: Boolean
        get() = prefs.getBoolean(KEY_BG_SYNC_ENABLED, true)
        set(value) {
            prefs.edit().putBoolean(KEY_BG_SYNC_ENABLED, value).apply()
        }

    var lastSyncAt: String?
        get() = prefs.getString(KEY_LAST_SYNC_AT, null)
        set(value) {
            prefs.edit().putString(KEY_LAST_SYNC_AT, value).apply()
        }

    var lastSyncStatus: String?
        get() = prefs.getString(KEY_LAST_SYNC_STATUS, null)
        set(value) {
            prefs.edit().putString(KEY_LAST_SYNC_STATUS, value).apply()
        }

    var lastSyncError: String?
        get() = prefs.getString(KEY_LAST_SYNC_ERROR, null)
        set(value) {
            prefs.edit().putString(KEY_LAST_SYNC_ERROR, value).apply()
        }

    fun isConfigured(): Boolean {
        return validateServerUrl(serverUrl) == null && deviceSyncToken.isNotBlank()
    }

    fun saveConnection(url: String, token: String) {
        prefs.edit()
            .putString(KEY_SERVER_URL, normalizeServerUrl(url))
            .putString(KEY_DEVICE_TOKEN, token.trim())
            .apply()
    }

    fun recordSyncSuccess(syncedAtIso: String, summary: String) {
        prefs.edit()
            .putString(KEY_LAST_SYNC_AT, syncedAtIso)
            .putString(KEY_LAST_SYNC_STATUS, summary)
            .remove(KEY_LAST_SYNC_ERROR)
            .apply()
    }

    fun recordSyncFailure(attemptedAtIso: String, errorMessage: String) {
        prefs.edit()
            .putString(KEY_LAST_SYNC_AT, attemptedAtIso)
            .putString(KEY_LAST_SYNC_STATUS, "Failed")
            .putString(KEY_LAST_SYNC_ERROR, errorMessage)
            .apply()
    }

    companion object {
        private const val PREFS_NAME = "macro_sync_secure_prefs"
        private const val KEY_SERVER_URL = "server_url"
        private const val KEY_DEVICE_TOKEN = "device_sync_token"
        private const val KEY_BG_SYNC_ENABLED = "background_sync_enabled"
        private const val KEY_LAST_SYNC_AT = "last_sync_at"
        private const val KEY_LAST_SYNC_STATUS = "last_sync_status"
        private const val KEY_LAST_SYNC_ERROR = "last_sync_error"

        fun normalizeServerUrl(raw: String): String {
            return raw.trim().trimEnd('/')
        }

        fun validateServerUrl(raw: String): String? {
            val normalized = normalizeServerUrl(raw)
            if (normalized.isBlank()) {
                return "Server URL is required."
            }
            val parsed = normalized.toHttpUrlOrNull()
                ?: return "Enter a valid URL (e.g. https://macro-sync.example.workers.dev)."
            val host = parsed.host
            if (host.isBlank()) {
                return "Server URL must include a valid host."
            }
            val isLocalDevHost = host.equals("localhost", ignoreCase = true) || host == "10.0.2.2"
            if (parsed.scheme != "https" && !(parsed.scheme == "http" && isLocalDevHost)) {
                return "Server URL must use https:// (http:// is only allowed for localhost or 10.0.2.2)."
            }
            return null
        }

        private fun createPreferences(context: Context): SharedPreferences {
            var lastError: Throwable? = null
            repeat(2) {
                try {
                    val masterKey = MasterKey.Builder(context)
                        .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
                        .build()
                    return EncryptedSharedPreferences.create(
                        context,
                        PREFS_NAME,
                        masterKey,
                        EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
                        EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
                    )
                } catch (e: Exception) {
                    lastError = e
                }
            }
            throw IllegalStateException(
                "Unable to initialize encrypted preferences storage for MacroSync credentials.",
                lastError
            )
        }
    }
}
