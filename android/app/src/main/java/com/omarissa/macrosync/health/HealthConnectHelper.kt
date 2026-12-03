package com.omarissa.macrosync.health

import android.content.Context
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.NutritionRecord
import androidx.health.connect.client.records.WeightRecord
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import java.time.Instant
import java.time.ZoneId
import java.time.temporal.ChronoUnit

enum class HealthConnectAvailability {
    AVAILABLE,
    UPDATE_REQUIRED,
    UNAVAILABLE
}

data class PermissionSummary(
    val granted: Set<String>,
    val missing: Set<String>
) {
    val allCoreGranted: Boolean
        get() = HealthConnectHelper.CORE_PERMISSIONS.all { it in granted }

    val backgroundGranted: Boolean
        get() = HealthPermission.PERMISSION_READ_HEALTH_DATA_IN_BACKGROUND in granted
}

class HealthConnectHelper(private val context: Context) {

    fun getAvailability(): HealthConnectAvailability {
        return when (HealthConnectClient.getSdkStatus(context)) {
            HealthConnectClient.SDK_AVAILABLE -> HealthConnectAvailability.AVAILABLE
            HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED -> HealthConnectAvailability.UPDATE_REQUIRED
            else -> HealthConnectAvailability.UNAVAILABLE
        }
    }

    private fun getClient(): HealthConnectClient = HealthConnectClient.getOrCreate(context)

    suspend fun getPermissionSummary(): PermissionSummary {
        if (getAvailability() != HealthConnectAvailability.AVAILABLE) {
            return PermissionSummary(granted = emptySet(), missing = ALL_PERMISSIONS)
        }
        val granted = getClient().permissionController.getGrantedPermissions()
        val relevantGranted = ALL_PERMISSIONS.intersect(granted)
        val missing = ALL_PERMISSIONS - relevantGranted
        return PermissionSummary(granted = relevantGranted, missing = missing)
    }

    suspend fun readRecentNutrition(
        days: Long = 7L,
        now: Instant = Instant.now(),
        zoneId: ZoneId = ZoneId.systemDefault()
    ): List<NutritionRecord> {
        val client = getClient()
        val startDate = now.atZone(zoneId).toLocalDate().minusDays((days - 1L).coerceAtLeast(0L))
        val start = startDate.atStartOfDay(zoneId).toInstant()
        val end = now.plus(1L, ChronoUnit.HOURS)
        val results = mutableListOf<NutritionRecord>()
        var pageToken: String? = null
        do {
            val response = client.readRecords(
                ReadRecordsRequest(
                    recordType = NutritionRecord::class,
                    timeRangeFilter = TimeRangeFilter.between(start, end),
                    pageToken = pageToken
                )
            )
            results.addAll(response.records)
            pageToken = response.pageToken
        } while (pageToken != null)
        return results
    }

    suspend fun readRecentWeights(
        days: Long = 7L,
        now: Instant = Instant.now(),
        zoneId: ZoneId = ZoneId.systemDefault()
    ): List<WeightRecord> {
        val client = getClient()
        val startDate = now.atZone(zoneId).toLocalDate().minusDays((days - 1L).coerceAtLeast(0L))
        val start = startDate.atStartOfDay(zoneId).toInstant()
        val end = now.plus(1L, ChronoUnit.HOURS)
        val results = mutableListOf<WeightRecord>()
        var pageToken: String? = null
        do {
            val response = client.readRecords(
                ReadRecordsRequest(
                    recordType = WeightRecord::class,
                    timeRangeFilter = TimeRangeFilter.between(start, end),
                    pageToken = pageToken
                )
            )
            results.addAll(response.records)
            pageToken = response.pageToken
        } while (pageToken != null)
        return results
    }

    suspend fun insertNutrition(record: NutritionRecord): String? {
        val response = getClient().insertRecords(listOf(record))
        return response.recordIdsList.firstOrNull()
    }

    suspend fun deleteNutrition(hcRecordId: String) {
        getClient().deleteRecords(
            recordType = NutritionRecord::class,
            recordIdsList = listOf(hcRecordId),
            clientRecordIdsList = emptyList()
        )
    }

    suspend fun insertWeight(record: WeightRecord): String? {
        val response = getClient().insertRecords(listOf(record))
        return response.recordIdsList.firstOrNull()
    }

    companion object {
        val CORE_PERMISSIONS: Set<String> = setOf(
            HealthPermission.getReadPermission(NutritionRecord::class),
            HealthPermission.getWritePermission(NutritionRecord::class),
            HealthPermission.getReadPermission(WeightRecord::class),
            HealthPermission.getWritePermission(WeightRecord::class)
        )

        val ALL_PERMISSIONS: Set<String> = CORE_PERMISSIONS + setOf(
            HealthPermission.PERMISSION_READ_HEALTH_DATA_IN_BACKGROUND
        )

        fun humanLabel(permission: String): String = when (permission) {
            HealthPermission.getReadPermission(NutritionRecord::class) -> "Read Nutrition"
            HealthPermission.getWritePermission(NutritionRecord::class) -> "Write Nutrition"
            HealthPermission.getReadPermission(WeightRecord::class) -> "Read Weight"
            HealthPermission.getWritePermission(WeightRecord::class) -> "Write Weight"
            HealthPermission.PERMISSION_READ_HEALTH_DATA_IN_BACKGROUND -> "Background Read"
            else -> permission.substringAfterLast('.')
        }
    }
}
