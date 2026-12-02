package com.omarissa.macrosync.ui

import android.app.Application
import android.net.Uri
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import androidx.work.ExistingPeriodicWorkPolicy
import com.omarissa.macrosync.data.ApiClient
import com.omarissa.macrosync.data.ExportFileImporter
import com.omarissa.macrosync.data.MacroFactorImportResult
import com.omarissa.macrosync.data.SettingsStore
import com.omarissa.macrosync.data.StatusSummary
import com.omarissa.macrosync.health.HealthConnectAvailability
import com.omarissa.macrosync.health.HealthConnectHelper
import com.omarissa.macrosync.health.PermissionSummary
import com.omarissa.macrosync.sync.SyncManager
import com.omarissa.macrosync.sync.SyncScheduler
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class MainUiState(
    val serverUrl: String = "",
    val deviceSyncToken: String = "",
    val serverUrlError: String? = null,
    val isConfigured: Boolean = false,
    val backgroundSyncEnabled: Boolean = true,
    val availability: HealthConnectAvailability = HealthConnectAvailability.AVAILABLE,
    val permissions: PermissionSummary = PermissionSummary(emptySet(), HealthConnectHelper.ALL_PERMISSIONS),
    val status: StatusSummary? = null,
    val isRefreshingStatus: Boolean = false,
    val statusError: String? = null,
    val isSyncing: Boolean = false,
    val lastSyncAt: String? = null,
    val lastSyncStatus: String? = null,
    val lastSyncError: String? = null,
    val isImporting: Boolean = false,
    val lastImportResult: MacroFactorImportResult? = null,
    val snackbarMessage: String? = null
)

class MainViewModel(application: Application) : AndroidViewModel(application) {

    private val settingsStore = SettingsStore(application)
    private val healthConnect = HealthConnectHelper(application)
    private val apiClient = ApiClient()
    private val syncManager = SyncManager(
        context = application,
        settingsStore = settingsStore,
        healthConnect = healthConnect,
        apiClient = apiClient
    )
    private val exporter = ExportFileImporter(
        context = application,
        settingsStore = settingsStore,
        apiClient = apiClient
    )

    private val _uiState = MutableStateFlow(
        MainUiState(
            serverUrl = settingsStore.serverUrl,
            deviceSyncToken = settingsStore.deviceSyncToken,
            isConfigured = settingsStore.isConfigured(),
            backgroundSyncEnabled = settingsStore.backgroundSyncEnabled,
            availability = healthConnect.getAvailability(),
            lastSyncAt = settingsStore.lastSyncAt,
            lastSyncStatus = settingsStore.lastSyncStatus,
            lastSyncError = settingsStore.lastSyncError
        )
    )
    val uiState: StateFlow<MainUiState> = _uiState.asStateFlow()

    init {
        refreshPermissions()
        if (settingsStore.isConfigured()) {
            refreshStatus()
        }
    }

    fun onServerUrlChanged(value: String) {
        _uiState.update { it.copy(serverUrl = value, serverUrlError = null) }
    }

    fun onTokenChanged(value: String) {
        _uiState.update { it.copy(deviceSyncToken = value) }
    }

    fun saveConnectionSettings() {
        val current = _uiState.value
        val normalizedUrl = SettingsStore.normalizeServerUrl(current.serverUrl)
        val trimmedToken = current.deviceSyncToken.trim()

        val urlError = SettingsStore.validateServerUrl(normalizedUrl)
        if (urlError != null) {
            _uiState.update {
                it.copy(
                    serverUrlError = urlError,
                    snackbarMessage = urlError
                )
            }
            return
        }

        if (trimmedToken.isBlank()) {
            _uiState.update {
                it.copy(
                    serverUrlError = null,
                    snackbarMessage = "Device Sync Token is required."
                )
            }
            return
        }

        settingsStore.saveConnection(normalizedUrl, trimmedToken)
        val configured = settingsStore.isConfigured()

        _uiState.update {
            it.copy(
                serverUrl = normalizedUrl,
                deviceSyncToken = trimmedToken,
                serverUrlError = null,
                isConfigured = configured,
                snackbarMessage = "Connection settings saved"
            )
        }

        if (configured && settingsStore.backgroundSyncEnabled) {
            SyncScheduler.schedulePeriodicSync(getApplication(), ExistingPeriodicWorkPolicy.UPDATE)
        }
        if (configured) {
            refreshStatus()
        }
    }

    fun setBackgroundSyncEnabled(enabled: Boolean) {
        settingsStore.backgroundSyncEnabled = enabled
        _uiState.update { it.copy(backgroundSyncEnabled = enabled) }
        if (enabled && settingsStore.isConfigured()) {
            SyncScheduler.schedulePeriodicSync(getApplication(), ExistingPeriodicWorkPolicy.UPDATE)
        } else {
            SyncScheduler.cancelPeriodicSync(getApplication())
        }
    }

    fun refreshPermissions() {
        viewModelScope.launch {
            val availability = healthConnect.getAvailability()
            val summary = runCatching { healthConnect.getPermissionSummary() }
                .getOrElse { PermissionSummary(emptySet(), HealthConnectHelper.ALL_PERMISSIONS) }
            _uiState.update {
                it.copy(
                    availability = availability,
                    permissions = summary
                )
            }
        }
    }

    fun refreshStatus() {
        if (!settingsStore.isConfigured()) return
        viewModelScope.launch {
            _uiState.update { it.copy(isRefreshingStatus = true, statusError = null) }
            try {
                val summary = apiClient.fetchStatus(
                    serverUrl = settingsStore.serverUrl,
                    token = settingsStore.deviceSyncToken
                )
                _uiState.update {
                    it.copy(
                        status = summary,
                        isRefreshingStatus = false,
                        statusError = null
                    )
                }
            } catch (e: Exception) {
                _uiState.update {
                    it.copy(
                        isRefreshingStatus = false,
                        statusError = e.message ?: "Failed to load status"
                    )
                }
            }
        }
    }

    fun triggerSyncNow() {
        viewModelScope.launch {
            _uiState.update { it.copy(isSyncing = true) }
            val result = syncManager.runSync()
            _uiState.update {
                it.copy(
                    isSyncing = false,
                    lastSyncAt = settingsStore.lastSyncAt,
                    lastSyncStatus = settingsStore.lastSyncStatus,
                    lastSyncError = settingsStore.lastSyncError,
                    snackbarMessage = if (result.ok) result.message else "Sync failed: ${result.message}"
                )
            }
            if (result.ok) {
                refreshStatus()
            }
        }
    }

    fun importExportFile(uri: Uri) {
        viewModelScope.launch {
            _uiState.update { it.copy(isImporting = true) }
            val result = exporter.importFromUri(uri)
            _uiState.update {
                it.copy(
                    isImporting = false,
                    lastImportResult = result,
                    snackbarMessage = if (result.ok && result.error.isNullOrBlank()) {
                        "Imported ${result.targetsCount} targets, ${result.expenditureCount} TDEE, ${result.weightsCount} weights"
                    } else {
                        "Import failed: ${result.error ?: "Unknown error"}"
                    }
                )
            }
            if (result.ok && result.error.isNullOrBlank()) {
                refreshStatus()
            }
        }
    }

    fun clearSnackbar() {
        _uiState.update { it.copy(snackbarMessage = null) }
    }
}
