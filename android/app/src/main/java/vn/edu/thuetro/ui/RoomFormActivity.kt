package vn.edu.thuetro.ui

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.util.Log
import android.view.View
import android.widget.*
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
import androidx.lifecycle.lifecycleScope
import coil.load
import com.google.android.material.textfield.TextInputEditText
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.MultipartBody
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import retrofit2.HttpException
import vn.edu.thuetro.R
import vn.edu.thuetro.data.*
import vn.edu.thuetro.vision.BitmapDecodeHelper
import vn.edu.thuetro.vision.ImageQualityScanner
import vn.edu.thuetro.vision.ImageScanResult
import java.io.File
import java.io.IOException


class RoomFormActivity : AppCompatActivity() {
    private val roomId by lazy { intent.getLongExtra("room_id", -1) }
    private val statusCodes = listOf("AVAILABLE", "RESERVED", "RENTED", "HIDDEN")
    private val statusLabels = listOf("Còn trống", "Đã giữ chỗ", "Đã cho thuê", "Ẩn tin")
    private lateinit var api: ApiService
    private val uploadedImageHashes = mutableListOf<String>()
    private var pendingCameraUri: Uri? = null
    private var lastSourceWasCamera = false
    private val pickImage = registerForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        lastSourceWasCamera = false
        uri?.let { scanAndReviewImage(it) }
    }
    private val takePicture = registerForActivityResult(ActivityResultContracts.TakePicture()) { captured ->
        val uri = pendingCameraUri
        pendingCameraUri = null
        if (captured && uri != null) {
            lastSourceWasCamera = true
            scanAndReviewImage(uri)
        }
    }
    private var latitude: Double? = null
    private var longitude: Double? = null
    private val pickLocation = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val data = result.data
        if (result.resultCode == RESULT_OK && data != null && data.hasExtra("lat") && data.hasExtra("lng")) {
            latitude = data.getDoubleExtra("lat", 0.0)
            longitude = data.getDoubleExtra("lng", 0.0)
            refreshLocationText()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_room_form)
        applySafeArea()
        findViewById<com.google.android.material.appbar.MaterialToolbar>(R.id.toolbar).setNavigationOnClickListener { finish() }
        api = ApiClient.service(this)
        findViewById<Spinner>(R.id.status).adapter = ArrayAdapter(this, android.R.layout.simple_spinner_dropdown_item, statusLabels)
        findViewById<Spinner>(R.id.areaSpinner).adapter = ArrayAdapter(this, android.R.layout.simple_spinner_dropdown_item, AreaCatalog.options.map { it.label })
        findViewById<Button>(R.id.save).setOnClickListener { save() }
        findViewById<Button>(R.id.delete).setOnClickListener { confirm("Ẩn tin đăng", "Tin sẽ không còn hiển thị với người thuê.") { delete() } }
        findViewById<Button>(R.id.pickImage).setOnClickListener { pickImage.launch("image/*") }
        findViewById<Button>(R.id.captureImage).setOnClickListener { launchCameraCapture() }
        findViewById<Button>(R.id.pickLocation).setOnClickListener {
            val i = Intent(this, MapPickerActivity::class.java)
            latitude?.let { i.putExtra("lat", it) }
            longitude?.let { i.putExtra("lng", it) }
            pickLocation.launch(i)
        }
        refreshLocationText()
        loadAmenities()
    }

    private fun launchCameraCapture() {
        runCatching {
            val dir = File(cacheDir, "captures").apply { mkdirs() }
            val photoFile = File(dir, "room_${System.currentTimeMillis()}.jpg")
            val uri = FileProvider.getUriForFile(this, "${packageName}.fileprovider", photoFile)
            pendingCameraUri = uri
            takePicture.launch(uri)
        }.onFailure {
            toast("Không mở được camera trên thiết bị này.")
        }
    }

    private fun setImageButtonsEnabled(enabled: Boolean) {
        findViewById<Button>(R.id.pickImage).isEnabled = enabled
        findViewById<Button>(R.id.captureImage).isEnabled = enabled
    }

    private fun scanAndReviewImage(uri: Uri) {
        lifecycleScope.launch {
            try {
                setImageButtonsEnabled(false)
                toast("Đang quét kiểm định ảnh AI (6 tầng)...")
                val result = ImageQualityScanner.scan(
                    context = this@RoomFormActivity,
                    uri = uri,
                    localExistingHashes = uploadedImageHashes,
                    remoteHashChecker = { hash ->
                        runCatching {
                            api.checkImageHash(hash, roomId.takeIf { it > 0 }).data
                        }.getOrNull()
                    }
                )
                if (result == null) {
                    toast("Không đọc được ảnh đã chọn.")
                    return@launch
                }
                ImageScanResultDialog.show(
                    context = this@RoomFormActivity,
                    scope = lifecycleScope,
                    initialResult = result,
                    onConfirmUpload = { approved -> uploadApprovedImage(approved) },
                    onChooseAnother = {
                        if (lastSourceWasCamera) launchCameraCapture() else pickImage.launch("image/*")
                    }
                )
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.e("RoomForm", "Image scan failed", e)
                toast("Không thể phân tích ảnh. Vui lòng thử ảnh khác.")
            } finally {
                setImageButtonsEnabled(true)
            }
        }
    }

    private fun uploadApprovedImage(scanResult: ImageScanResult) {
        lifecycleScope.launch {
            try {
                setImageButtonsEnabled(false)
                toast("Đang tải ảnh đã kiểm định lên...")
                val bytes = withContext(Dispatchers.Default) {
                    BitmapDecodeHelper.compressToJpegBytes(scanResult.workingBitmap, quality = 88)
                }
                val body = bytes.toRequestBody("image/jpeg".toMediaTypeOrNull())
                val part = MultipartBody.Part.createFormData("image", "room.jpg", body)
                val result = api.uploadImage(part, hash = scanResult.dHash)
                val url = result.data?.get("url")
                if (result.success && url != null) {
                    uploadedImageHashes.add(scanResult.dHash)
                    addImageUrl(url)
                    toast(if (scanResult.hasFaceBlurApplied) "Đã tải ảnh (đã làm mờ khuôn mặt)." else "Đã kiểm định và thêm ảnh.")
                } else {
                    toast(result.message.ifBlank { "Tải ảnh lên thất bại." })
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                toast(e.apiMessage() ?: "Tải ảnh lên thất bại. Kiểm tra kết nối tới server.")
            } finally {
                if (!scanResult.workingBitmap.isRecycled) scanResult.workingBitmap.recycle()
                setImageButtonsEnabled(true)
            }
        }
    }

    private fun addImageUrl(url: String) {
        val field = findViewById<TextInputEditText>(R.id.images)
        val current = field.text?.toString().orEmpty().trim()
        field.setText(if (current.isBlank()) url else "$current\n$url")
        refreshPreview()
    }

    private fun refreshPreview() {
        val holder = findViewById<LinearLayout>(R.id.imagePreview)
        holder.removeAllViews()
        val size = (88 * resources.displayMetrics.density).toInt()
        val margin = (8 * resources.displayMetrics.density).toInt()
        value(R.id.images).lines().map { it.trim() }.filter { it.isNotBlank() }.forEach { url ->
            val iv = ImageView(this).apply {
                layoutParams = LinearLayout.LayoutParams(size, size).apply { marginEnd = margin }
                scaleType = ImageView.ScaleType.CENTER_CROP
                load(url)
            }
            holder.addView(iv)
        }
    }

    private fun refreshLocationText() {
        val lat = latitude; val lng = longitude
        findViewById<TextView>(R.id.locationText).text =
            if (lat != null && lng != null) "Vị trí đã chọn: %.5f, %.5f".format(lat, lng) else "Chưa chọn vị trí"
    }

    private fun loadAmenities() = lifecycleScope.launch {
        try {
            val amenities = api.amenities().data.orEmpty()
            val holder = findViewById<LinearLayout>(R.id.amenityContainer)
            amenities.forEach { amenity ->
                holder.addView(CheckBox(this@RoomFormActivity).apply { id = View.generateViewId(); tag = amenity.id; text = amenity.name })
            }
            if (roomId > 0) loadRoom()
        } catch (_: Exception) { toast("Không tải được biểu mẫu.") }
    }

    private fun loadRoom() = lifecycleScope.launch {
        try {
            val room = api.room(roomId).data ?: return@launch
            findViewById<com.google.android.material.appbar.MaterialToolbar>(R.id.toolbar).title = "Chỉnh sửa phòng"
            text(R.id.title, room.title); text(R.id.description, room.description); text(R.id.address, room.address)
            findViewById<Spinner>(R.id.areaSpinner).setSelection(AreaCatalog.options.indexOfFirst { it.district == room.district && it.city == room.city }.coerceAtLeast(0))
            text(R.id.price, room.price.toString()); text(R.id.area, room.area.toString()); text(R.id.maxTenants, room.maxTenants.toString())
            text(R.id.deposit, room.deposit.toString()); text(R.id.electricityPrice, room.electricityPrice.toString())
            text(R.id.waterPrice, room.waterPrice.toString()); text(R.id.internetFee, room.internetFee.toString())
            text(R.id.images, room.images.joinToString("\n")); refreshPreview()
            latitude = room.latitude; longitude = room.longitude; refreshLocationText()
            findViewById<Spinner>(R.id.status).setSelection(statusCodes.indexOf(room.status).coerceAtLeast(0))
            val selected = room.amenities.map { it.id }.toSet()
            val holder = findViewById<LinearLayout>(R.id.amenityContainer)
            for (index in 0 until holder.childCount) {
                (holder.getChildAt(index) as? CheckBox)?.isChecked = (holder.getChildAt(index).tag as? Long) in selected
            }
            findViewById<Button>(R.id.delete).visibility = View.VISIBLE
        } catch (_: Exception) { toast("Không tải được phòng.") }
    }

    private fun save() {
        val title = value(R.id.title); val address = value(R.id.address)
        val price = value(R.id.price).toLongOrNull(); val area = value(R.id.area).toDoubleOrNull()
        if (title.isBlank() || address.isBlank() || price == null || price <= 0 || area == null || area <= 0) {
            toast("Nhập đủ tiêu đề, địa chỉ, giá và diện tích hợp lệ."); return
        }
        val checks = findViewById<LinearLayout>(R.id.amenityContainer)
        val amenityIds = (0 until checks.childCount).mapNotNull { (checks.getChildAt(it) as? CheckBox)?.takeIf { check -> check.isChecked }?.tag as? Long }
        val selectedArea = AreaCatalog.options[findViewById<Spinner>(R.id.areaSpinner).selectedItemPosition]
        val body = RoomUpsertRequest(
            title, value(R.id.description).ifBlank { null }, address, null, selectedArea.district, selectedArea.city,
            price, area, value(R.id.maxTenants).toIntOrNull()?.coerceAtLeast(1) ?: 2,
            value(R.id.deposit).toLongOrNull()?.coerceAtLeast(0) ?: 0,
            value(R.id.electricityPrice).toLongOrNull()?.coerceAtLeast(0) ?: 3500,
            value(R.id.waterPrice).toLongOrNull()?.coerceAtLeast(0) ?: 15000,
            value(R.id.internetFee).toLongOrNull()?.coerceAtLeast(0) ?: 0,
            statusCodes[findViewById<Spinner>(R.id.status).selectedItemPosition],
            value(R.id.images).lines().map { it.trim() }.filter { it.isNotBlank() }, amenityIds, latitude, longitude,
            uploadedImageHashes.takeIf { it.isNotEmpty() }
        )
        val saveButton = findViewById<Button>(R.id.save)
        if (!saveButton.isEnabled) return
        saveButton.isEnabled = false
        lifecycleScope.launch {
            try {
                val result = if (roomId > 0) api.updateRoom(roomId, body) else api.createRoom(body)
                toast(result.message.ifBlank { if (result.success) "Đã lưu tin đăng." else "Không lưu được phòng." })
                if (result.success) finish()
            } catch (e: CancellationException) {
                throw e
            } catch (e: HttpException) {
                val message = runCatching {
                    JSONObject(e.response()?.errorBody()?.string().orEmpty()).optString("message")
                }.getOrDefault("")
                Log.w("RoomForm", "Save rejected: HTTP "+e.code())
                toast(message.ifBlank {
                    when (e.code()) {
                        401 -> "Phiên đăng nhập hết hạn. Vui lòng đăng nhập lại."
                        403 -> "Tài khoản chưa có quyền đăng phòng. Vui lòng kiểm tra vai trò Chủ trọ."
                        else -> "Không lưu được phòng (HTTP "+e.code()+"). Vui lòng thử lại."
                    }
                })
            } catch (e: IOException) {
                Log.e("RoomForm", "Save connection or response failure", e)
                toast("Không nhận được phản hồi hợp lệ. Kiểm tra kết nối và danh sách tin trước khi lưu lại.")
            } catch (e: Exception) {
                Log.e("RoomForm", "Save failed", e)
                toast("Không xử lý được kết quả lưu. Kiểm tra danh sách tin trước khi thử lại.")
            } finally {
                saveButton.isEnabled = true
            }
        }
    }

    private fun delete() = lifecycleScope.launch {
        try { val result = api.deleteRoom(roomId); toast(result.message); if (result.success) finish() }
        catch (_: Exception) { toast("Không thể ẩn tin đăng.") }
    }

    private fun value(id: Int) = findViewById<TextInputEditText>(id).text?.toString()?.trim().orEmpty()
    private fun text(id: Int, value: String?) { findViewById<TextInputEditText>(id).setText(value.orEmpty()) }
}
