package com.omarissa.macrosync.ui

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.filled.Login
import androidx.compose.material.icons.automirrored.filled.Logout
import androidx.compose.material.icons.filled.AccountCircle
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.CloudUpload
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Sync
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.health.connect.client.PermissionController
import androidx.lifecycle.ViewModelProvider
import com.omarissa.macrosync.data.MacroFactorImportResult
import com.omarissa.macrosync.data.MacroTotals
import com.omarissa.macrosync.data.SettingsStore
import com.omarissa.macrosync.data.TodayFoodEntry
import com.omarissa.macrosync.health.HealthConnectAvailability
import com.omarissa.macrosync.health.HealthConnectHelper
import com.omarissa.macrosync.health.HealthConnectMappers
import com.omarissa.macrosync.ui.theme.MacroSyncTheme
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.abs
import kotlin.math.roundToInt

class MainActivity : ComponentActivity() {

    private val viewModel: MainViewModel by lazy {
        ViewModelProvider(this)[MainViewModel::class.java]
    }

    private var lastHandledAuthUri: String? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        lastHandledAuthUri = savedInstanceState?.getString(STATE_LAST_HANDLED_AUTH_URI)
        handleAuthIntent(intent)

        setContent {
            MacroSyncTheme {
                MacroSyncScreen(
                    viewModel = viewModel,
                    onSignInClick = ::launchGoogleSignIn
                )
            }
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString(STATE_LAST_HANDLED_AUTH_URI, lastHandledAuthUri)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleAuthIntent(intent)
    }

    private fun handleAuthIntent(intent: Intent?) {
        if (intent == null) return
        if ((intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return
        val uri: Uri = intent.data ?: return
        if (uri.scheme == "macrosync" && uri.host == "auth" && uri.path == "/callback") {
            val uriString = uri.toString()
            if (uriString == lastHandledAuthUri) {
                intent.data = null
                return
            }
            lastHandledAuthUri = uriString
            intent.data = null
            viewModel.handleAuthCallback(uri)
        }
    }

    private fun launchGoogleSignIn() {
        val uri = viewModel.buildGoogleSignInUri() ?: return
        val launched = try {
            CustomTabsIntent.Builder().build().launchUrl(this, uri)
            true
        } catch (_: Exception) {
            runCatching {
                startActivity(Intent(Intent.ACTION_VIEW, uri))
                true
            }.getOrDefault(false)
        }
        if (!launched) {
            viewModel.onSignInLaunchFailed("No browser found to open Google sign-in.")
        }
    }

    companion object {
        private const val STATE_LAST_HANDLED_AUTH_URI = "last_handled_auth_uri"
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun MacroSyncScreen(
    viewModel: MainViewModel,
    onSignInClick: () -> Unit
) {
    val state by viewModel.uiState.collectAsState()
    val snackbarHostState = remember { SnackbarHostState() }
    var showSettings by rememberSaveable { mutableStateOf(false) }

    BackHandler(enabled = showSettings) {
        showSettings = false
    }

    val permissionLauncher = rememberLauncherForActivityResult(
        contract = PermissionController.createRequestPermissionResultContract()
    ) {
        viewModel.refreshPermissions()
    }

    val filePickerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocument()
    ) { uri ->
        if (uri != null) {
            viewModel.importExportFile(uri)
        }
    }

    LaunchedEffect(state.snackbarMessage) {
        val msg = state.snackbarMessage ?: return@LaunchedEffect
        snackbarHostState.showSnackbar(msg)
        viewModel.clearSnackbar()
    }

    Scaffold(
        topBar = {
            if (showSettings) {
                TopAppBar(
                    title = { Text("Settings") },
                    navigationIcon = {
                        IconButton(onClick = { showSettings = false }) {
                            Icon(
                                imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                                contentDescription = "Back"
                            )
                        }
                    }
                )
            } else {
                TopAppBar(
                    title = { Text("MacroSync") },
                    actions = {
                        IconButton(
                            onClick = { viewModel.triggerSyncNow() },
                            enabled = state.isSignedIn && !state.isSyncing
                        ) {
                            if (state.isSyncing) {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(20.dp),
                                    strokeWidth = 2.dp
                                )
                            } else {
                                Icon(
                                    imageVector = Icons.Default.Sync,
                                    contentDescription = "Sync now"
                                )
                            }
                        }
                        IconButton(onClick = { showSettings = true }) {
                            Icon(
                                imageVector = Icons.Default.Settings,
                                contentDescription = "Settings"
                            )
                        }
                    }
                )
            }
        },
        snackbarHost = { SnackbarHost(snackbarHostState) }
    ) { padding ->
        if (showSettings) {
            SettingsContent(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding)
                    .verticalScroll(rememberScrollState())
                    .padding(16.dp),
                state = state,
                onSignInClick = onSignInClick,
                onSignOutClick = viewModel::signOut,
                onUrlChange = viewModel::onServerUrlChanged,
                onSaveUrl = viewModel::saveServerUrl,
                onGrantPermissions = {
                    permissionLauncher.launch(HealthConnectHelper.ALL_PERMISSIONS)
                },
                onToggleBackgroundSync = viewModel::setBackgroundSyncEnabled,
                onPickExport = {
                    filePickerLauncher.launch(
                        arrayOf(
                            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                            "application/vnd.ms-excel",
                            "text/csv",
                            "text/comma-separated-values",
                            "application/octet-stream"
                        )
                    )
                }
            )
        } else {
            HomeContent(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding)
                    .verticalScroll(rememberScrollState())
                    .padding(16.dp),
                state = state,
                onSignInClick = onSignInClick,
                onGrantPermissions = {
                    permissionLauncher.launch(HealthConnectHelper.ALL_PERMISSIONS)
                },
                onStepDate = viewModel::stepFoodLogDate,
                onDeleteEntry = viewModel::deleteFoodEntry
            )
        }
    }
}

@Composable
private fun HomeContent(
    modifier: Modifier,
    state: MainUiState,
    onSignInClick: () -> Unit,
    onGrantPermissions: () -> Unit,
    onStepDate: (Int) -> Unit,
    onDeleteEntry: (TodayFoodEntry) -> Unit
) {
    Column(
        modifier = modifier,
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        if (!state.isSignedIn || !state.permissions.allCoreGranted) {
            SetupBannerCard(
                state = state,
                onSignInClick = onSignInClick,
                onGrantPermissions = onGrantPermissions
            )
        }

        LiveStatusCard(state = state)

        FoodLogCard(
            entries = state.todayEntries,
            selectedDayOffset = state.selectedDayOffset,
            selectedDateLabel = state.selectedDateLabel,
            canStepBackward = state.canStepBackward,
            canStepForward = state.canStepForward,
            deletingEntryId = state.deletingEntryId,
            onStepDate = onStepDate,
            onDeleteEntry = onDeleteEntry
        )
    }
}

@Composable
private fun SettingsContent(
    modifier: Modifier,
    state: MainUiState,
    onSignInClick: () -> Unit,
    onSignOutClick: () -> Unit,
    onUrlChange: (String) -> Unit,
    onSaveUrl: () -> Unit,
    onGrantPermissions: () -> Unit,
    onToggleBackgroundSync: (Boolean) -> Unit,
    onPickExport: () -> Unit
) {
    Column(
        modifier = modifier,
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        AccountCard(
            state = state,
            onSignInClick = onSignInClick,
            onSignOutClick = onSignOutClick,
            onUrlChange = onUrlChange,
            onSaveUrl = onSaveUrl
        )

        PermissionsCard(
            state = state,
            onGrantPermissions = onGrantPermissions
        )

        BackgroundSyncCard(
            enabled = state.backgroundSyncEnabled,
            onToggle = onToggleBackgroundSync
        )

        MacroFactorExportCard(
            isSignedIn = state.isSignedIn,
            isImporting = state.isImporting,
            lastImportResult = state.lastImportResult,
            onPickExport = onPickExport
        )
    }
}

@Composable
private fun SetupBannerCard(
    state: MainUiState,
    onSignInClick: () -> Unit,
    onGrantPermissions: () -> Unit
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.secondaryContainer
        )
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Text(
                text = "Finish Setup",
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.onSecondaryContainer
            )

            if (!state.isSignedIn) {
                Text(
                    text = "Sign in with Google to sync your daily macros and Health Connect.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSecondaryContainer
                )
                Button(
                    onClick = onSignInClick,
                    enabled = !state.isSigningIn,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    if (state.isSigningIn) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(16.dp),
                            strokeWidth = 2.dp,
                            color = MaterialTheme.colorScheme.onPrimary
                        )
                    } else {
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.Login,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp)
                        )
                    }
                    Spacer(modifier = Modifier.size(8.dp))
                    Text(if (state.isSigningIn) "Signing in…" else "Sign in with Google")
                }
            }

            if (!state.permissions.allCoreGranted) {
                val permPrompt = when (state.availability) {
                    HealthConnectAvailability.AVAILABLE ->
                        "Grant Health Connect permissions to view and sync nutrition entries."
                    HealthConnectAvailability.UPDATE_REQUIRED ->
                        "Update Health Connect on this device to enable syncing."
                    HealthConnectAvailability.UNAVAILABLE ->
                        "Health Connect is unavailable on this device."
                }
                Text(
                    text = permPrompt,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSecondaryContainer
                )
                if (state.availability == HealthConnectAvailability.AVAILABLE) {
                    Button(
                        onClick = onGrantPermissions,
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Text("Grant Health Connect Permissions")
                    }
                }
            }
        }
    }
}

@Composable
private fun LiveStatusCard(state: MainUiState) {
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = "Today's Macros",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold
                )
                if (state.isRefreshingStatus) {
                    CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
                } else if (!state.status?.date.isNullOrBlank()) {
                    Text(
                        text = state.status?.date.orEmpty(),
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }

            if (!state.isSignedIn) {
                Text(
                    text = "Sign in with Google to view your daily macro progress.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            } else {
                state.statusError?.let { err ->
                    Text(
                        text = "Status error: $err",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.error
                    )
                }

                val consumed = state.status?.consumed
                val target = state.status?.target
                if (consumed != null || target != null) {
                    MacroProgressSection(consumed = consumed, target = target)
                } else {
                    Text(
                        text = "No nutrition summary yet. Tap the Sync icon above or import an export in Settings.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }

                HorizontalDivider()

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    MetricBadge(
                        label = "Expenditure",
                        value = state.status?.expenditureKcal?.let { "${it.roundToInt()} kcal" } ?: "—"
                    )
                    MetricBadge(
                        label = "Weight",
                        value = state.status?.latestWeightKg?.let {
                            String.format(Locale.US, "%.1f lbs", it * 2.20462262)
                        } ?: "—"
                    )
                    MetricBadge(
                        label = "Pending Writes",
                        value = "${state.status?.pendingWritesCount ?: 0}"
                    )
                }
            }

            val lastSyncDisplay = state.lastSyncAt ?: state.status?.lastSyncAt
            if (!lastSyncDisplay.isNullOrBlank() || !state.lastSyncError.isNullOrBlank()) {
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    if (!lastSyncDisplay.isNullOrBlank()) {
                        Text(
                            text = "Last synced ${formatLastSyncTimestamp(lastSyncDisplay)}",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                    if (!state.lastSyncError.isNullOrBlank()) {
                        Text(
                            text = state.lastSyncError,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.error
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun FoodLogCard(
    entries: List<TodayFoodEntry>,
    selectedDayOffset: Int,
    selectedDateLabel: String,
    canStepBackward: Boolean,
    canStepForward: Boolean,
    deletingEntryId: String?,
    onStepDate: (Int) -> Unit,
    onDeleteEntry: (TodayFoodEntry) -> Unit
) {
    var pendingDeleteEntry by remember { mutableStateOf<TodayFoodEntry?>(null) }

    pendingDeleteEntry?.let { entry ->
        AlertDialog(
            onDismissRequest = { pendingDeleteEntry = null },
            title = { Text("Delete food entry?") },
            text = {
                Text(
                    "Remove \"${entry.name}\" (${entry.calories.roundToInt()} kcal) from Health Connect?"
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        pendingDeleteEntry = null
                        onDeleteEntry(entry)
                    }
                ) {
                    Text(
                        text = "Delete",
                        color = MaterialTheme.colorScheme.error
                    )
                }
            },
            dismissButton = {
                TextButton(onClick = { pendingDeleteEntry = null }) {
                    Text("Cancel")
                }
            }
        )
    }

    Card(modifier = Modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = "Food Log",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold
                )
                Surface(
                    shape = RoundedCornerShape(999.dp),
                    color = MaterialTheme.colorScheme.secondaryContainer,
                    contentColor = MaterialTheme.colorScheme.onSecondaryContainer
                ) {
                    Text(
                        text = "${entries.size} ${if (entries.size == 1) "item" else "items"}",
                        style = MaterialTheme.typography.labelMedium,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp)
                    )
                }
            }

            Surface(
                shape = RoundedCornerShape(12.dp),
                color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.6f),
                modifier = Modifier.fillMaxWidth()
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 4.dp, vertical = 2.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    IconButton(
                        onClick = { onStepDate(-1) },
                        enabled = canStepBackward
                    ) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.KeyboardArrowLeft,
                            contentDescription = "Previous day"
                        )
                    }
                    Text(
                        text = selectedDateLabel,
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Medium
                    )
                    IconButton(
                        onClick = { onStepDate(1) },
                        enabled = canStepForward
                    ) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.KeyboardArrowRight,
                            contentDescription = "Next day"
                        )
                    }
                }
            }

            if (entries.isEmpty()) {
                Text(
                    text = if (selectedDayOffset == 0) {
                        "No foods logged today yet."
                    } else {
                        "No foods logged for $selectedDateLabel."
                    },
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            } else {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    entries.forEachIndexed { index, entry ->
                        if (index > 0) {
                            HorizontalDivider()
                        }
                        FoodEntryRow(
                            entry = entry,
                            isDeleting = deletingEntryId == entry.hcRecordId,
                            deleteEnabled = deletingEntryId == null,
                            onDeleteClick = { pendingDeleteEntry = entry }
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun FoodEntryRow(
    entry: TodayFoodEntry,
    isDeleting: Boolean,
    deleteEnabled: Boolean,
    onDeleteClick: () -> Unit
) {
    val isMacroSync = entry.sourceApp == TodayFoodEntry.MACROSYNC_PACKAGE
    val sourceLabel = HealthConnectMappers.formatSourceAppLabel(entry.sourceApp)

    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            Text(
                text = entry.name,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Bold,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )
            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Surface(
                    shape = RoundedCornerShape(6.dp),
                    color = if (isMacroSync) {
                        MaterialTheme.colorScheme.primaryContainer
                    } else {
                        MaterialTheme.colorScheme.surfaceVariant
                    },
                    contentColor = if (isMacroSync) {
                        MaterialTheme.colorScheme.onPrimaryContainer
                    } else {
                        MaterialTheme.colorScheme.onSurfaceVariant
                    }
                ) {
                    Text(
                        text = sourceLabel,
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.Medium,
                        modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp)
                    )
                }
                Text(
                    text = entry.timeLabel,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
            Text(
                text = "${entry.calories.roundToInt()} kcal • ${entry.proteinGrams.roundToInt()}P • ${entry.carbsGrams.roundToInt()}C • ${entry.fatGrams.roundToInt()}F",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }

        if (entry.canDelete) {
            IconButton(
                onClick = onDeleteClick,
                enabled = deleteEnabled && !isDeleting
            ) {
                if (isDeleting) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(18.dp),
                        strokeWidth = 2.dp
                    )
                } else {
                    Icon(
                        imageVector = Icons.Default.Delete,
                        contentDescription = "Delete ${entry.name}",
                        tint = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }
        }
    }
}

@Composable
private fun MacroProgressSection(consumed: MacroTotals?, target: MacroTotals?) {
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        MacroBarRow(
            label = "Calories",
            consumed = consumed?.calories ?: 0.0,
            target = target?.calories,
            unit = "kcal"
        )
        MacroBarRow(
            label = "Protein",
            consumed = consumed?.proteinGrams ?: 0.0,
            target = target?.proteinGrams,
            unit = "g"
        )
        MacroBarRow(
            label = "Carbs",
            consumed = consumed?.carbsGrams ?: 0.0,
            target = target?.carbsGrams,
            unit = "g"
        )
        MacroBarRow(
            label = "Fat",
            consumed = consumed?.fatGrams ?: 0.0,
            target = target?.fatGrams,
            unit = "g"
        )
    }
}

@Composable
private fun MacroBarRow(
    label: String,
    consumed: Double,
    target: Double?,
    unit: String
) {
    val consumedInt = consumed.roundToInt()
    val targetInt = target?.takeIf { it > 0.0 }?.roundToInt()
    val remaining = targetInt?.let { it - consumedInt }

    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Medium
            )
            Row(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                val primaryText = if (targetInt != null) {
                    "$consumedInt / $targetInt $unit"
                } else {
                    "$consumedInt $unit"
                }
                Text(
                    text = primaryText,
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.SemiBold
                )
                if (remaining != null) {
                    val deltaText = if (remaining >= 0) {
                        "${remaining} left"
                    } else {
                        "+${abs(remaining)} over"
                    }
                    Text(
                        text = "($deltaText)",
                        style = MaterialTheme.typography.labelSmall,
                        color = if (remaining >= 0) {
                            MaterialTheme.colorScheme.onSurfaceVariant
                        } else {
                            MaterialTheme.colorScheme.error
                        }
                    )
                }
            }
        }
        if (target != null && target > 0.0) {
            LinearProgressIndicator(
                progress = { (consumed / target).toFloat().coerceIn(0f, 1f) },
                modifier = Modifier
                    .fillMaxWidth()
                    .height(6.dp)
            )
        }
    }
}

@Composable
private fun MetricBadge(label: String, value: String) {
    Column {
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
        Text(
            text = value,
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.SemiBold
        )
    }
}

@Composable
private fun AccountCard(
    state: MainUiState,
    onSignInClick: () -> Unit,
    onSignOutClick: () -> Unit,
    onUrlChange: (String) -> Unit,
    onSaveUrl: () -> Unit
) {
    var advancedExpanded by rememberSaveable { mutableStateOf(false) }
    val showAdvanced = advancedExpanded || state.serverUrlError != null

    Card(modifier = Modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Text(
                text = "Account",
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold
            )

            if (state.isSignedIn) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Icon(
                        imageVector = Icons.Default.AccountCircle,
                        contentDescription = null,
                        modifier = Modifier.size(36.dp),
                        tint = MaterialTheme.colorScheme.primary
                    )
                    Column(modifier = Modifier.weight(1f)) {
                        if (!state.userName.isNullOrBlank()) {
                            Text(
                                text = state.userName,
                                style = MaterialTheme.typography.bodyLarge,
                                fontWeight = FontWeight.Medium
                            )
                        }
                        Text(
                            text = state.userEmail ?: "Signed in",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }

                OutlinedButton(
                    onClick = onSignOutClick,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Filled.Logout,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                    Spacer(modifier = Modifier.size(8.dp))
                    Text("Sign out")
                }
            } else {
                Text(
                    text = "Sign in with Google to sync Health Connect data and MacroFactor exports.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )

                Button(
                    onClick = onSignInClick,
                    enabled = !state.isSigningIn,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    if (state.isSigningIn) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(16.dp),
                            strokeWidth = 2.dp,
                            color = MaterialTheme.colorScheme.onPrimary
                        )
                    } else {
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.Login,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp)
                        )
                    }
                    Spacer(modifier = Modifier.size(8.dp))
                    Text(if (state.isSigningIn) "Signing in…" else "Sign in with Google")
                }
            }

            HorizontalDivider()

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { advancedExpanded = !showAdvanced }
                    .padding(vertical = 4.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = "Advanced: Server URL",
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                Icon(
                    imageVector = if (showAdvanced) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                    contentDescription = if (showAdvanced) "Collapse server URL" else "Expand server URL",
                    tint = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }

            AnimatedVisibility(visible = showAdvanced) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = state.serverUrl,
                        onValueChange = onUrlChange,
                        label = { Text("Server URL") },
                        placeholder = { Text(SettingsStore.DEFAULT_SERVER_URL) },
                        isError = state.serverUrlError != null,
                        supportingText = state.serverUrlError?.let { err -> { Text(err) } },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedButton(
                        onClick = onSaveUrl,
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Text("Save Server URL")
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PermissionsCard(
    state: MainUiState,
    onGrantPermissions: () -> Unit
) {
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Text(
                text = "Health Connect Permissions",
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold
            )

            val availabilityText = when (state.availability) {
                HealthConnectAvailability.AVAILABLE -> "Health Connect available"
                HealthConnectAvailability.UPDATE_REQUIRED -> "Health Connect update required"
                HealthConnectAvailability.UNAVAILABLE -> "Health Connect unavailable on this device"
            }
            Text(
                text = availabilityText,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )

            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                HealthConnectHelper.ALL_PERMISSIONS.forEach { perm ->
                    val granted = perm in state.permissions.granted
                    AssistChip(
                        onClick = { if (!granted) onGrantPermissions() },
                        label = { Text(HealthConnectHelper.humanLabel(perm)) },
                        leadingIcon = {
                            Icon(
                                imageVector = if (granted) Icons.Default.CheckCircle else Icons.Default.Warning,
                                contentDescription = null,
                                modifier = Modifier.size(16.dp),
                                tint = if (granted) {
                                    MaterialTheme.colorScheme.primary
                                } else {
                                    MaterialTheme.colorScheme.error
                                }
                            )
                        }
                    )
                }
            }

            if (state.permissions.missing.isNotEmpty() &&
                state.availability == HealthConnectAvailability.AVAILABLE
            ) {
                Button(
                    onClick = onGrantPermissions,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text("Grant Permissions")
                }
            }
        }
    }
}

@Composable
private fun BackgroundSyncCard(
    enabled: Boolean,
    onToggle: (Boolean) -> Unit
) {
    Card(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = "Background Sync (Every 15 min)",
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.Medium
                )
                Text(
                    text = "Uses WorkManager when connected to the network",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
            Switch(
                checked = enabled,
                onCheckedChange = onToggle
            )
        }
    }
}

@Composable
private fun MacroFactorExportCard(
    isSignedIn: Boolean,
    isImporting: Boolean,
    lastImportResult: MacroFactorImportResult?,
    onPickExport: () -> Unit
) {
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Text(
                text = "MacroFactor Export",
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold
            )
            Text(
                text = "Import your MacroFactor spreadsheet to sync daily targets, expenditure (TDEE), and weight trends.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            OutlinedButton(
                onClick = onPickExport,
                enabled = isSignedIn && !isImporting,
                modifier = Modifier.fillMaxWidth()
            ) {
                if (isImporting) {
                    CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
                } else {
                    Icon(
                        imageVector = Icons.Default.CloudUpload,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                }
                Spacer(modifier = Modifier.size(8.dp))
                Text(if (isImporting) "Uploading…" else "Import MacroFactor Export (.xlsx)")
            }

            lastImportResult?.let { result ->
                ImportSummaryBanner(result)
            }
        }
    }
}

@Composable
private fun ImportSummaryBanner(result: MacroFactorImportResult) {
    val ok = result.ok && result.error.isNullOrBlank()
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(10.dp),
        color = if (ok) {
            MaterialTheme.colorScheme.secondaryContainer
        } else {
            MaterialTheme.colorScheme.errorContainer
        },
        contentColor = if (ok) {
            MaterialTheme.colorScheme.onSecondaryContainer
        } else {
            MaterialTheme.colorScheme.onErrorContainer
        }
    ) {
        Column(
            modifier = Modifier.padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            Text(
                text = if (ok) "Last Import (${result.filename})" else "Export Import Failed",
                style = MaterialTheme.typography.labelLarge,
                fontWeight = FontWeight.SemiBold
            )
            if (ok) {
                Text(
                    text = "Targets: ${result.targetsCount} • Expenditure: ${result.expenditureCount} • Weights: ${result.weightsCount}",
                    style = MaterialTheme.typography.bodySmall
                )
            } else {
                Text(
                    text = result.error ?: "Unknown error",
                    style = MaterialTheme.typography.bodySmall
                )
            }
        }
    }
}

private val LAST_SYNC_TIME_FORMATTER: DateTimeFormatter =
    DateTimeFormatter.ofPattern("h:mm a", Locale.US)
private val LAST_SYNC_DATE_TIME_FORMATTER: DateTimeFormatter =
    DateTimeFormatter.ofPattern("MMM d, h:mm a", Locale.US)

private fun formatLastSyncTimestamp(iso: String): String {
    val instant = runCatching { Instant.parse(iso.trim()) }.getOrNull() ?: return iso
    val zoneId = ZoneId.systemDefault()
    val zoned = instant.atZone(zoneId)
    val today = LocalDate.now(zoneId)
    return if (zoned.toLocalDate() == today) {
        "today at ${zoned.format(LAST_SYNC_TIME_FORMATTER)}"
    } else {
        zoned.format(LAST_SYNC_DATE_TIME_FORMATTER)
    }
}
