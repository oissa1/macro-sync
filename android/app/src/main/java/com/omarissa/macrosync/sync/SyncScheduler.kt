package com.omarissa.macrosync.sync

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import com.omarissa.macrosync.data.SettingsStore
import java.util.concurrent.TimeUnit

object SyncScheduler {

    private const val UNIQUE_PERIODIC_WORK_NAME = "macro_sync_health_connect_periodic"

    fun schedulePeriodicSync(
        context: Context,
        intervalMinutes: Int = SettingsStore.DEFAULT_SYNC_INTERVAL_MINUTES,
        policy: ExistingPeriodicWorkPolicy = ExistingPeriodicWorkPolicy.KEEP
    ) {
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()

        val clampedMinutes = intervalMinutes.coerceAtLeast(15).toLong()
        val request = PeriodicWorkRequestBuilder<HealthConnectSyncWorker>(clampedMinutes, TimeUnit.MINUTES)
            .setConstraints(constraints)
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 5, TimeUnit.MINUTES)
            .build()

        WorkManager.getInstance(context.applicationContext).enqueueUniquePeriodicWork(
            UNIQUE_PERIODIC_WORK_NAME,
            policy,
            request
        )
    }

    fun schedule(
        context: Context,
        intervalMinutes: Int = SettingsStore.DEFAULT_SYNC_INTERVAL_MINUTES,
        replaceExisting: Boolean = false
    ) {
        val policy = if (replaceExisting) {
            ExistingPeriodicWorkPolicy.UPDATE
        } else {
            ExistingPeriodicWorkPolicy.KEEP
        }
        schedulePeriodicSync(context, intervalMinutes, policy)
    }

    fun cancel(context: Context) {
        cancelPeriodicSync(context)
    }

    fun cancelPeriodicSync(context: Context) {
        WorkManager.getInstance(context.applicationContext)
            .cancelUniqueWork(UNIQUE_PERIODIC_WORK_NAME)
    }
}
