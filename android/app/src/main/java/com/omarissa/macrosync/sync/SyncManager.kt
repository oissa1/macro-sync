package com.omarissa.macrosync.sync

import android.content.Context
import com.omarissa.macrosync.data.ApiClient
import com.omarissa.macrosync.data.FlexibleParsers
import com.omarissa.macrosync.data.HealthConnectSyncRequest
import com.omarissa.macrosync.data.HttpException
import com.omarissa.macrosync.data.PendingWriteDto
import com.omarissa.macrosync.data.SettingsStore
import com.omarissa.macrosync.data.SyncAckItemDto
import com.omarissa.macrosync.health.HealthConnectAvailability
import com.omarissa.macrosync.health.HealthConnectHelper
import com.omarissa.macrosync.health.HealthConnectMappers
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.io.IOException
import java.time.Instant
import java.time.ZoneId

data class SyncRunResult(
    val ok: Boolean,
    val syncedAt: String,
    val uploadedNutrition: Int = 0,
    val uploadedWeights: Int = 0,
    val appliedWrites: Int = 0,
    val failedWrites: Int = 0,
    val message: String,
    val retryable: Boolean = false
)

class SyncManager(
    context: Context,
    private val settingsStore: SettingsStore = SettingsStore(context),
    private val healthConnect: HealthConnectHelper = HealthConnectHelper(context),
    private val apiClient: ApiClient = ApiClient()
) {

    suspend fun runSync(daysBack: Long = 7L, isBackground: Boolean = false): SyncRunResult =
        syncMutex.withLock {
            val now = Instant.now()
            val syncedAtIso = now.toString()

            if (!settingsStore.isConfigured()) {
                val msg = "Sign in with Google in MacroSync to enable syncing"
                settingsStore.recordSyncFailure(syncedAtIso, msg)
                return@withLock SyncRunResult(ok = false, syncedAt = syncedAtIso, message = msg, retryable = false)
            }

            if (healthConnect.getAvailability() != HealthConnectAvailability.AVAILABLE) {
                val msg = "Health Connect is not available on this device"
                settingsStore.recordSyncFailure(syncedAtIso, msg)
                return@withLock SyncRunResult(ok = false, syncedAt = syncedAtIso, message = msg, retryable = false)
            }

            val perms = healthConnect.getPermissionSummary()
            if (!perms.allCoreGranted) {
                val msg = "Missing Health Connect permissions: ${
                    perms.missing.joinToString { HealthConnectHelper.humanLabel(it) }
                }"
                settingsStore.recordSyncFailure(syncedAtIso, msg)
                return@withLock SyncRunResult(ok = false, syncedAt = syncedAtIso, message = msg, retryable = false)
            }

            if (isBackground && !perms.backgroundGranted) {
                val msg = "Background Health Connect read permission not granted"
                settingsStore.recordSyncFailure(syncedAtIso, msg)
                return@withLock SyncRunResult(ok = false, syncedAt = syncedAtIso, message = msg, retryable = false)
            }

            try {
                val zoneId = ZoneId.systemDefault()
                val todayLocal = now.atZone(zoneId).toLocalDate()
                val windowStartLocal = todayLocal.minusDays((daysBack - 1L).coerceAtLeast(0L))
                val nutritionRecords = healthConnect.readRecentNutrition(days = daysBack, now = now, zoneId = zoneId)
                val weightRecords = healthConnect.readRecentWeights(days = daysBack, now = now, zoneId = zoneId)

                val request = HealthConnectSyncRequest(
                    syncedAt = syncedAtIso,
                    timezone = zoneId.id,
                    windowStartDate = windowStartLocal.toString(),
                    windowEndDate = todayLocal.toString(),
                    nutrition = nutritionRecords.map { HealthConnectMappers.nutritionRecordToDto(it, zoneId) },
                    weights = weightRecords.map { HealthConnectMappers.weightRecordToDto(it, zoneId) },
                    deletedNutritionIds = emptyList(),
                    deletedWeightIds = emptyList()
                )

                val response = apiClient.syncHealthConnect(
                    serverUrl = settingsStore.serverUrl,
                    token = settingsStore.deviceSyncToken,
                    payload = request
                )

                val ackItems = applyPendingWrites(response.pendingWrites, zoneId, now)
                if (ackItems.isNotEmpty()) {
                    apiClient.ackPendingWrites(
                        serverUrl = settingsStore.serverUrl,
                        token = settingsStore.deviceSyncToken,
                        results = ackItems
                    )
                }

                val appliedCount = ackItems.count { it.status == "applied" }
                val failedCount = ackItems.count { it.status == "failed" }
                val summary = buildString {
                    append("Synced ${request.nutrition.size} meals, ${request.weights.size} weights")
                    if (ackItems.isNotEmpty()) {
                        append("; wrote $appliedCount/${ackItems.size} pending")
                    }
                }

                settingsStore.recordSyncSuccess(syncedAtIso, summary)
                SyncRunResult(
                    ok = true,
                    syncedAt = syncedAtIso,
                    uploadedNutrition = request.nutrition.size,
                    uploadedWeights = request.weights.size,
                    appliedWrites = appliedCount,
                    failedWrites = failedCount,
                    message = summary
                )
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val errorMsg = e.message ?: e::class.java.simpleName
                val isRetryable = when (e) {
                    is HttpException -> e.statusCode >= 500 || e.statusCode == 408 || e.statusCode == 429
                    is IOException -> true
                    else -> false
                }
                settingsStore.recordSyncFailure(syncedAtIso, errorMsg)
                SyncRunResult(
                    ok = false,
                    syncedAt = syncedAtIso,
                    message = errorMsg,
                    retryable = isRetryable
                )
            }
        }

    private suspend fun applyPendingWrites(
        pendingWrites: List<PendingWriteDto>,
        zoneId: ZoneId,
        now: Instant
    ): List<SyncAckItemDto> {
        return pendingWrites.map { item ->
            try {
                when (item.kind.trim().lowercase()) {
                    "nutrition" -> {
                        val payload = FlexibleParsers.parsePendingNutrition(item.payload)
                        val record = HealthConnectMappers.pendingNutritionToRecord(
                            payload = payload,
                            clientRecordId = "macrosync-nutrition-${item.id}",
                            zoneId = zoneId,
                            now = now
                        )
                        val insertedId = healthConnect.insertNutrition(record)
                        SyncAckItemDto(
                            id = item.id,
                            status = "applied",
                            hcRecordId = insertedId
                        )
                    }
                    "weight" -> {
                        val payload = FlexibleParsers.parsePendingWeight(item.payload)
                        val record = HealthConnectMappers.pendingWeightToRecord(
                            payload = payload,
                            clientRecordId = "macrosync-weight-${item.id}",
                            zoneId = zoneId,
                            now = now
                        )
                        val insertedId = healthConnect.insertWeight(record)
                        SyncAckItemDto(
                            id = item.id,
                            status = "applied",
                            hcRecordId = insertedId
                        )
                    }
                    "delete_nutrition" -> {
                        val payload = FlexibleParsers.parsePendingDeleteNutrition(item.payload)
                        healthConnect.deleteNutrition(payload.hcRecordId)
                        SyncAckItemDto(
                            id = item.id,
                            status = "applied",
                            hcRecordId = payload.hcRecordId
                        )
                    }
                    "update_nutrition" -> {
                        val payload = FlexibleParsers.parsePendingUpdateNutrition(item.payload)
                        healthConnect.deleteNutrition(payload.hcRecordId)
                        val record = HealthConnectMappers.pendingUpdateNutritionToRecord(
                            payload = payload,
                            clientRecordId = "macrosync-nutrition-${item.id}",
                            zoneId = zoneId,
                            now = now
                        )
                        val newId = healthConnect.insertNutrition(record)
                        SyncAckItemDto(
                            id = item.id,
                            status = "applied",
                            hcRecordId = newId ?: payload.hcRecordId
                        )
                    }
                    else -> {
                        SyncAckItemDto(
                            id = item.id,
                            status = "failed",
                            error = "Unsupported pending write kind: ${item.kind}"
                        )
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                SyncAckItemDto(
                    id = item.id,
                    status = "failed",
                    error = e.message ?: e::class.java.simpleName
                )
            }
        }
    }

    companion object {
        private val syncMutex = Mutex()
    }
}
