package com.omarissa.macrosync.data

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.IOException

class ExportFileImporter(
    private val context: Context,
    private val settingsStore: SettingsStore = SettingsStore(context),
    private val apiClient: ApiClient = ApiClient()
) {

    suspend fun importFromUri(uri: Uri, fallbackMimeType: String? = null): MacroFactorImportResult {
        val filename = resolveDisplayName(uri)
        if (!settingsStore.isConfigured()) {
            return MacroFactorImportResult(
                ok = false,
                filename = filename,
                error = "Configure Server URL and Device Sync Token in MacroSync first."
            )
        }

        val mimeType = runCatching { context.contentResolver.getType(uri) }.getOrNull() ?: fallbackMimeType

        val bytes = try {
            withContext(Dispatchers.IO) {
                readBoundedBytes(uri)
            }
        } catch (e: FileTooLargeException) {
            return MacroFactorImportResult(
                ok = false,
                filename = filename,
                error = e.message ?: "Selected file exceeds the 15 MB size limit."
            )
        } catch (e: SecurityException) {
            return MacroFactorImportResult(
                ok = false,
                filename = filename,
                error = "Permission denied while reading shared file: ${e.message ?: "SecurityException"}"
            )
        } catch (e: CancellationException) {
            throw e
        } catch (e: IOException) {
            return MacroFactorImportResult(
                ok = false,
                filename = filename,
                error = e.message ?: "Unable to read shared file."
            )
        } catch (e: Exception) {
            return MacroFactorImportResult(
                ok = false,
                filename = filename,
                error = e.message ?: e::class.java.simpleName
            )
        }

        if (bytes.isEmpty()) {
            return MacroFactorImportResult(
                ok = false,
                filename = filename,
                error = "Selected file is empty."
            )
        }

        return try {
            apiClient.uploadMacroFactorExport(
                serverUrl = settingsStore.serverUrl,
                token = settingsStore.deviceSyncToken,
                filename = filename,
                bytes = bytes,
                mimeType = mimeType
            )
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            MacroFactorImportResult(
                ok = false,
                filename = filename,
                error = e.message ?: e::class.java.simpleName
            )
        }
    }

    private fun readBoundedBytes(uri: Uri): ByteArray {
        val inputStream = context.contentResolver.openInputStream(uri)
            ?: throw IOException("Unable to open shared file.")
        inputStream.use { stream ->
            val output = ByteArrayOutputStream()
            val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
            var totalRead = 0
            while (true) {
                val read = stream.read(buffer)
                if (read == -1) break
                totalRead += read
                if (totalRead > MAX_EXPORT_BYTES) {
                    throw FileTooLargeException("Selected file exceeds the 15 MB size limit.")
                }
                output.write(buffer, 0, read)
            }
            return output.toByteArray()
        }
    }

    private class FileTooLargeException(message: String) : IOException(message)

    companion object {
        const val MAX_EXPORT_BYTES: Int = 15 * 1024 * 1024
    }

    private fun resolveDisplayName(uri: Uri): String {
        val queried = runCatching {
            context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
                ?.use { cursor ->
                    if (cursor.moveToFirst()) {
                        val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                        if (idx >= 0) cursor.getString(idx) else null
                    } else {
                        null
                    }
                }
        }.getOrNull()

        return queried?.takeIf { it.isNotBlank() }
            ?: uri.lastPathSegment?.substringAfterLast('/')?.takeIf { it.isNotBlank() }
            ?: "macrofactor-export.xlsx"
    }
}
