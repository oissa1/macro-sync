package com.omarissa.macrosync.ui

import android.app.Application
import android.net.Uri
import android.os.Build
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.omarissa.macrosync.data.ApiClient
import com.omarissa.macrosync.data.ExportFileImporter
import com.omarissa.macrosync.data.MacroFactorImportResult
import com.omarissa.macrosync.data.PkceHelper
import com.omarissa.macrosync.data.SettingsStore
import com.omarissa.macrosync.data.StatusSummary
import com.omarissa.macrosync.health.HealthConnectAvailability
import com.omarissa.macrosync.health.HealthConnectHelper
import com.omarissa.macrosync.health.PermissionSummary
import com.omarissa.macrosync.sync.SyncManager
import com.omarissa.macrosync.sync.SyncScheduler
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class MainUiState(
    val serverUrl: String = SettingsStore.DEFAULT_SERVER_URL,
    val serverUrlError: String? = null,
    val userEmail: String? = null,
    val userName: String? = null,
    val isSignedIn: Boolean = false,
    val isSigningIn: Boolean = false,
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
            userEmail = settingsStore.userEmail,
            userName = settingsStore.userName,
            isSignedIn = settingsStore.isSignedIn(),
            backgroundSyncEnabled = settingsStore.backgroundSyncEnabled,
            availability = healthConnect.getAvailability(),
            lastSyncAt = settingsStore.lastSyncAt,
            lastSyncStatus = settingsStore.lastSyncStatus,
            lastSyncError = settingsStore.lastSyncError
        )
    )
    val uiState: StateFlow<MainUiState> = _uiState.asStateFlow()

    private var refreshStatusJob: Job? = null

    init {
        refreshPermissions()
        if (settingsStore.isSignedIn()) {
            refreshStatus()
        }
    }

    fun onServerUrlChanged(value: String) {
        _uiState.update { it.copy(serverUrl = value, serverUrlError = null) }
    }

    fun saveServerUrl() {
        val normalizedUrl = SettingsStore.normalizeServerUrl(_uiState.value.serverUrl)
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

        val oldServerUrl = settingsStore.serverUrl
        val oldToken = settingsStore.deviceSyncToken
        val wasSignedIn = settingsStore.isSignedIn()
        val urlChanged = normalizedUrl != oldServerUrl

        settingsStore.serverUrl = normalizedUrl

        if (urlChanged && wasSignedIn) {
            refreshStatusJob?.cancel()
            refreshStatusJob = null
            settingsStore.clearAuth()
            SyncScheduler.cancel(getApplication())
            _uiState.update {
                it.copy(
                    serverUrl = normalizedUrl,
                    serverUrlError = null,
                    isSignedIn = false,
                    isSigningIn = false,
                    userEmail = null,
                    userName = null,
                    status = null,
                    statusError = null,
                    isRefreshingStatus = false,
                    lastImportResult = null,
                    snackbarMessage = "Server URL saved. Please sign in again."
                )
            }
            if (oldToken.isNotBlank() && SettingsStore.validateServerUrl(oldServerUrl) == null) {
                viewModelScope.launch {
                    apiClient.logout(serverUrl = oldServerUrl, token = oldToken)
                }
            }
            return
        }

        if (urlChanged) {
            settingsStore.pendingPkceVerifier = null
        }

        val signedIn = settingsStore.isSignedIn()
        _uiState.update {
            it.copy(
                serverUrl = normalizedUrl,
                serverUrlError = null,
                isSignedIn = signedIn,
                snackbarMessage = "Server URL saved"
            )
        }

        if (signedIn) {
            refreshStatus()
        }
    }

    fun buildGoogleSignInUri(): Uri? {
        val normalizedUrl = SettingsStore.normalizeServerUrl(_uiState.value.serverUrl)
        val urlError = SettingsStore.validateServerUrl(normalizedUrl)
        if (urlError != null) {
            _uiState.update {
                it.copy(
                    serverUrlError = urlError,
                    snackbarMessage = urlError
                )
            }
            return null
        }

        settingsStore.serverUrl = normalizedUrl
        val codeVerifier = PkceHelper.generateCodeVerifier()
        val codeChallenge = PkceHelper.generateCodeChallenge(codeVerifier)
        settingsStore.pendingPkceVerifier = codeVerifier

        _uiState.update {
            it.copy(
                serverUrl = normalizedUrl,
                serverUrlError = null
            )
        }

        return Uri.parse(normalizedUrl)
            .buildUpon()
            .appendPath("auth")
            .appendPath("google")
            .appendPath("login")
            .appendQueryParameter("flow", "mobile")
            .appendQueryParameter("code_challenge", codeChallenge)
            .appendQueryParameter("device_name", currentDeviceName())
            .build()
    }

    fun onSignInLaunchFailed(reason: String? = null) {
        settingsStore.pendingPkceVerifier = null
        _uiState.update {
            it.copy(
                isSigningIn = false,
                snackbarMessage = reason?.takeIf { msg -> msg.isNotBlank() }
                    ?: "Unable to open browser for Google sign-in."
            )
        }
    }

    fun handleAuthCallback(uri: Uri) {
        if (uri.scheme != "macrosync" || uri.host != "auth" || uri.path != "/callback") {
            return
        }
        if (_uiState.value.isSigningIn) {
            return
        }

        val authError = uri.getQueryParameter("error")
        if (!authError.isNullOrBlank()) {
            settingsStore.pendingPkceVerifier = null
            val description = uri.getQueryParameter("error_description")?.takeIf { it.isNotBlank() }
            _uiState.update {
                it.copy(
                    isSigningIn = false,
                    snackbarMessage = "Sign-in failed: ${description ?: authError}"
                )
            }
            return
        }

        val code = uri.getQueryParameter("code")
        val codeVerifier = settingsStore.pendingPkceVerifier
        settingsStore.pendingPkceVerifier = null
        if (code.isNullOrBlank() || codeVerifier.isNullOrBlank()) {
            _uiState.update {
                it.copy(
                    isSigningIn = false,
                    snackbarMessage = "Sign-in session expired. Please try again."
                )
            }
            return
        }

        _uiState.update { it.copy(isSigningIn = true) }
        viewModelScope.launch {
            try {
                val result = apiClient.exchangeMobileAuthCode(
                    serverUrl = settingsStore.serverUrl,
                    code = code,
                    codeVerifier = codeVerifier,
                    deviceName = currentDeviceName()
                )
                val token = result.token?.takeIf { it.isNotBlank() }
                if (result.ok && token != null) {
                    settingsStore.saveAuth(
                        token = token,
                        email = result.user?.email,
                        name = result.user?.name
                    )
                    val signedIn = settingsStore.isSignedIn()
                    _uiState.update {
                        it.copy(
                            isSigningIn = false,
                            isSignedIn = signedIn,
                            userEmail = settingsStore.userEmail,
                            userName = settingsStore.userName,
                            statusError = null,
                            snackbarMessage = "Signed in as ${settingsStore.userEmail ?: "Google user"}"
                        )
                    }
                    if (signedIn && settingsStore.backgroundSyncEnabled) {
                        SyncScheduler.schedule(getApplication(), replaceExisting = true)
                    }
                    if (signedIn) {
                        refreshStatus()
                    }
                } else {
                    _uiState.update {
                        it.copy(
                            isSigningIn = false,
                            snackbarMessage = "Sign-in failed: ${result.error ?: "Unable to complete sign-in"}"
                        )
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _uiState.update {
                    it.copy(
                        isSigningIn = false,
                        snackbarMessage = "Sign-in failed: ${e.message ?: "Network error"}"
                    )
                }
            }
        }
    }

    fun signOut() {
        refreshStatusJob?.cancel()
        refreshStatusJob = null

        val oldServerUrl = settingsStore.serverUrl
        val oldToken = settingsStore.deviceSyncToken

        settingsStore.clearAuth()
        SyncScheduler.cancel(getApplication())
        _uiState.update {
            it.copy(
                isSignedIn = false,
                isSigningIn = false,
                userEmail = null,
                userName = null,
                status = null,
                statusError = null,
                isRefreshingStatus = false,
                lastImportResult = null,
                snackbarMessage = "Signed out"
            )
        }

        if (oldToken.isNotBlank() && SettingsStore.validateServerUrl(oldServerUrl) == null) {
            viewModelScope.launch {
                apiClient.logout(serverUrl = oldServerUrl, token = oldToken)
            }
        }
    }

    fun setBackgroundSyncEnabled(enabled: Boolean) {
        settingsStore.backgroundSyncEnabled = enabled
        _uiState.update { it.copy(backgroundSyncEnabled = enabled) }
        if (enabled && settingsStore.isSignedIn()) {
            SyncScheduler.schedule(getApplication(), replaceExisting = true)
        } else {
            SyncScheduler.cancel(getApplication())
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
        if (!settingsStore.isSignedIn()) return
        refreshStatusJob?.cancel()
        val requestServerUrl = settingsStore.serverUrl
        val requestToken = settingsStore.deviceSyncToken
        refreshStatusJob = viewModelScope.launch {
            _uiState.update { it.copy(isRefreshingStatus = true, statusError = null) }
            try {
                val summary = apiClient.fetchStatus(
                    serverUrl = requestServerUrl,
                    token = requestToken
                )
                if (!settingsStore.isSignedIn() ||
                    settingsStore.serverUrl != requestServerUrl ||
                    settingsStore.deviceSyncToken != requestToken
                ) {
                    return@launch
                }
                summary.user?.let { user ->
                    settingsStore.userEmail = user.email
                    if (!user.name.isNullOrBlank()) {
                        settingsStore.userName = user.name
                    }
                }
                _uiState.update {
                    it.copy(
                        status = summary,
                        userEmail = settingsStore.userEmail,
                        userName = settingsStore.userName,
                        isRefreshingStatus = false,
                        statusError = null
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (!settingsStore.isSignedIn()) return@launch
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

    private fun currentDeviceName(): String {
        return Build.MODEL?.takeIf { it.isNotBlank() } ?: "Android"
    }
}
