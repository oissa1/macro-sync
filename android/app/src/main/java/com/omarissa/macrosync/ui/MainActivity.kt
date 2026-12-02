package com.omarissa.macrosync.ui

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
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
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.CloudUpload
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Sync
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material.icons.filled.Warning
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
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.health.connect.client.PermissionController
import androidx.lifecycle.viewmodel.compose.viewModel
import com.omarissa.macrosync.data.MacroFactorImportResult
import com.omarissa.macrosync.data.MacroTotals
import com.omarissa.macrosync.health.HealthConnectAvailability
import com.omarissa.macrosync.health.HealthConnectHelper
import com.omarissa.macrosync.ui.theme.MacroSyncTheme
import java.util.Locale
import kotlin.math.roundToInt

class MainActivity : ComponentActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            MacroSyncTheme {
                MacroSyncScreen()
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun MacroSyncScreen(viewModel: MainViewModel = viewModel()) {
    val state by viewModel.uiState.collectAsState()
    val snackbarHostState = remember { SnackbarHostState() }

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
            TopAppBar(
                title = { Text("MacroSync") },
                actions = {
                    IconButton(
                        onClick = {
                            viewModel.refreshPermissions()
                            viewModel.refreshStatus()
                        },
                        enabled = !state.isRefreshingStatus
                    ) {
                        Icon(Icons.Default.Refresh, contentDescription = "Refresh status")
                    }
                }
            )
        },
        snackbarHost = { SnackbarHost(snackbarHostState) }
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            LiveStatusCard(
                state = state,
                onSyncNow = { viewModel.triggerSyncNow() },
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

            state.lastImportResult?.let { importResult ->
                ImportSummaryCard(importResult)
            }

            PermissionsCard(
                state = state,
                onGrantPermissions = {
                    permissionLauncher.launch(HealthConnectHelper.ALL_PERMISSIONS)
                }
            )

            ConnectionSettingsCard(
                state = state,
                onUrlChange = viewModel::onServerUrlChanged,
                onTokenChange = viewModel::onTokenChanged,
                onSave = viewModel::saveConnectionSettings,
                onBackgroundSyncToggle = viewModel::setBackgroundSyncEnabled
            )
        }
    }
}

@Composable
private fun LiveStatusCard(
    state: MainUiState,
    onSyncNow: () -> Unit,
    onPickExport: () -> Unit
) {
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
                    text = "Live Status",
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

            if (!state.isConfigured) {
                Text(
                    text = "Enter your Cloudflare Worker URL and Device Sync Token below to connect.",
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
                        text = "No nutrition summary yet. Tap Sync Now or import a MacroFactor export.",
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
                        label = "Expenditure (TDEE)",
                        value = state.status?.expenditureKcal?.let { "${it.roundToInt()} kcal" } ?: "—"
                    )
                    MetricBadge(
                        label = "Pending Writes",
                        value = "${state.status?.pendingWritesCount ?: 0}"
                    )
                    MetricBadge(
                        label = "Weight",
                        value = state.status?.latestWeightKg?.let { String.format(Locale.US, "%.1f kg", it) } ?: "—"
                    )
                }
            }

            val lastSyncDisplay = state.lastSyncAt ?: state.status?.lastSyncAt
            if (!lastSyncDisplay.isNullOrBlank() || !state.lastSyncStatus.isNullOrBlank()) {
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        text = "Last Sync: ${lastSyncDisplay ?: "Never"}",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    if (!state.lastSyncStatus.isNullOrBlank()) {
                        Text(
                            text = state.lastSyncStatus,
                            style = MaterialTheme.typography.bodySmall,
                            color = if (state.lastSyncError != null) {
                                MaterialTheme.colorScheme.error
                            } else {
                                MaterialTheme.colorScheme.onSurfaceVariant
                            }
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

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Button(
                    onClick = onSyncNow,
                    enabled = state.isConfigured && !state.isSyncing,
                    modifier = Modifier.weight(1f)
                ) {
                    if (state.isSyncing) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(16.dp),
                            strokeWidth = 2.dp,
                            color = MaterialTheme.colorScheme.onPrimary
                        )
                    } else {
                        Icon(Icons.Default.Sync, contentDescription = null, modifier = Modifier.size(18.dp))
                    }
                    Spacer(modifier = Modifier.size(6.dp))
                    Text(if (state.isSyncing) "Syncing…" else "Sync Now")
                }

                OutlinedButton(
                    onClick = onPickExport,
                    enabled = state.isConfigured && !state.isImporting,
                    modifier = Modifier.weight(1f)
                ) {
                    if (state.isImporting) {
                        CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
                    } else {
                        Icon(Icons.Default.CloudUpload, contentDescription = null, modifier = Modifier.size(18.dp))
                    }
                    Spacer(modifier = Modifier.size(6.dp))
                    Text(if (state.isImporting) "Uploading…" else "Import .xlsx")
                }
            }
        }
    }
}

@Composable
private fun MacroProgressSection(consumed: MacroTotals?, target: MacroTotals?) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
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
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Text(text = label, style = MaterialTheme.typography.bodyMedium)
            val rightText = if (target != null && target > 0.0) {
                "${consumed.roundToInt()} / ${target.roundToInt()} $unit"
            } else {
                "${consumed.roundToInt()} $unit"
            }
            Text(
                text = rightText,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Medium
            )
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
private fun ImportSummaryCard(result: MacroFactorImportResult) {
    val ok = result.ok && result.error.isNullOrBlank()
    Card(
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(
            containerColor = if (ok) {
                MaterialTheme.colorScheme.secondaryContainer
            } else {
                MaterialTheme.colorScheme.errorContainer
            }
        )
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            Text(
                text = if (ok) "Last Export Import (${result.filename})" else "Export Import Failed",
                style = MaterialTheme.typography.titleSmall,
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
private fun ConnectionSettingsCard(
    state: MainUiState,
    onUrlChange: (String) -> Unit,
    onTokenChange: (String) -> Unit,
    onSave: () -> Unit,
    onBackgroundSyncToggle: (Boolean) -> Unit
) {
    var tokenVisible by remember { mutableStateOf(false) }

    Card(modifier = Modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Text(
                text = "Connection Settings",
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold
            )

            OutlinedTextField(
                value = state.serverUrl,
                onValueChange = onUrlChange,
                label = { Text("Worker Server URL") },
                placeholder = { Text("https://macro-sync.<subdomain>.workers.dev") },
                isError = state.serverUrlError != null,
                supportingText = state.serverUrlError?.let { err -> { Text(err) } },
                singleLine = true,
                modifier = Modifier.fillMaxWidth()
            )

            OutlinedTextField(
                value = state.deviceSyncToken,
                onValueChange = onTokenChange,
                label = { Text("Device Sync Token") },
                singleLine = true,
                visualTransformation = if (tokenVisible) {
                    VisualTransformation.None
                } else {
                    PasswordVisualTransformation()
                },
                trailingIcon = {
                    IconButton(onClick = { tokenVisible = !tokenVisible }) {
                        Icon(
                            imageVector = if (tokenVisible) Icons.Default.VisibilityOff else Icons.Default.Visibility,
                            contentDescription = if (tokenVisible) "Hide token" else "Show token"
                        )
                    }
                },
                modifier = Modifier.fillMaxWidth()
            )

            Button(
                onClick = onSave,
                modifier = Modifier.fillMaxWidth()
            ) {
                Text("Save Connection")
            }

            HorizontalDivider()

            Row(
                modifier = Modifier.fillMaxWidth(),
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
                    checked = state.backgroundSyncEnabled,
                    onCheckedChange = onBackgroundSyncToggle
                )
            }
        }
    }
}
