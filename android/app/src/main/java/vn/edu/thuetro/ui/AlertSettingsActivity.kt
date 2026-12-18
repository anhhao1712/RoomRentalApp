package vn.edu.thuetro.ui

import android.Manifest
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.View
import android.widget.ArrayAdapter
import android.widget.AutoCompleteTextView
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import androidx.work.WorkInfo
import androidx.work.WorkManager
import com.google.android.material.appbar.MaterialToolbar
import com.google.android.material.button.MaterialButton
import com.google.android.material.chip.Chip
import com.google.android.material.chip.ChipGroup
import com.google.android.material.materialswitch.MaterialSwitch
import com.google.android.material.slider.Slider
import com.google.android.material.textfield.TextInputEditText
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import vn.edu.thuetro.R
import vn.edu.thuetro.data.AlertSettings
import vn.edu.thuetro.data.AlertSettingsUpdateRequest
import vn.edu.thuetro.data.Amenity
import vn.edu.thuetro.data.ApiClient
import vn.edu.thuetro.data.AreaCatalog
import vn.edu.thuetro.data.FcmTokenManager
import vn.edu.thuetro.data.LearnedPreferences
import vn.edu.thuetro.data.RoomMatchWorker

class AlertSettingsActivity : AppCompatActivity() {

    private lateinit var progress: View
    private lateinit var contentScroll: View
    private lateinit var switchEnabled: MaterialSwitch
    private lateinit var tvDailyQuota: TextView
    private lateinit var permissionBanner: View
    private lateinit var tvLearnedSummary: TextView
    private lateinit var tvLearnedHint: TextView
    private lateinit var learnedChipsGroup: ChipGroup
    private lateinit var inputCustomDistrict: AutoCompleteTextView
    private lateinit var etMaxPrice: TextInputEditText
    private lateinit var chipGroupAmenities: ChipGroup
    private lateinit var sliderMinScore: Slider
    private lateinit var tvMinScoreValue: TextView
    private lateinit var btnSave: MaterialButton
    private lateinit var btnScanNow: MaterialButton

    private var amenities: List<Amenity> = emptyList()
    private val amenityChips = mutableMapOf<Long, Chip>()
    private var selectedDistrict: String? = null

    private val requestPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        refreshPermissionBanner()
        if (granted) {
            toast("Đã cấp quyền thông báo.")
        } else {
            toast("Bạn có thể bật lại quyền thông báo trong Cài đặt ứng dụng.")
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_alert_settings)
        applySafeArea()

        findViewById<MaterialToolbar>(R.id.toolbar).setNavigationOnClickListener { finish() }

        progress = findViewById(R.id.progress)
        contentScroll = findViewById(R.id.contentScroll)
        switchEnabled = findViewById(R.id.switchEnabled)
        tvDailyQuota = findViewById(R.id.tvDailyQuota)
        permissionBanner = findViewById(R.id.permissionBanner)
        tvLearnedSummary = findViewById(R.id.tvLearnedSummary)
        tvLearnedHint = findViewById(R.id.tvLearnedHint)
        learnedChipsGroup = findViewById(R.id.learnedChipsGroup)
        inputCustomDistrict = findViewById(R.id.inputCustomDistrict)
        etMaxPrice = findViewById(R.id.etMaxPrice)
        chipGroupAmenities = findViewById(R.id.chipGroupAmenities)
        sliderMinScore = findViewById(R.id.sliderMinScore)
        tvMinScoreValue = findViewById(R.id.tvMinScoreValue)
        btnSave = findViewById(R.id.btnSave)
        btnScanNow = findViewById(R.id.btnScanNow)

        setupDistrictDropdown()
        setupPricePresets()
        setupSlider()

        findViewById<View>(R.id.btnGrantPermission).setOnClickListener { requestOrOpenNotificationSettings() }
        findViewById<View>(R.id.btnResetCustom).setOnClickListener { resetCustomCriteria() }
        btnSave.setOnClickListener { saveSettings() }
        btnScanNow.setOnClickListener { saveAndScanNow() }

        refreshPermissionBanner()
        loadData()
    }

    override fun onResume() {
        super.onResume()
        refreshPermissionBanner()
    }

    private fun setupDistrictDropdown() {
        val options = listOf(AUTO_DISTRICT_LABEL) + AreaCatalog.options.map { it.district }
        inputCustomDistrict.setAdapter(
            ArrayAdapter(this, android.R.layout.simple_dropdown_item_1line, options)
        )
        inputCustomDistrict.setOnItemClickListener { _, _, position, _ ->
            selectedDistrict = if (position == 0) null else options[position]
        }
    }

    private fun setupPricePresets() {
        findViewById<View>(R.id.chipPriceAuto).setOnClickListener { etMaxPrice.setText("") }
        findViewById<View>(R.id.chipPrice2m).setOnClickListener { etMaxPrice.setText("2000000") }
        findViewById<View>(R.id.chipPrice3m).setOnClickListener { etMaxPrice.setText("3000000") }
        findViewById<View>(R.id.chipPrice4m).setOnClickListener { etMaxPrice.setText("4000000") }
        findViewById<View>(R.id.chipPrice5m).setOnClickListener { etMaxPrice.setText("5000000") }
    }

    private fun setupSlider() {
        sliderMinScore.addOnChangeListener { _, value, _ ->
            tvMinScoreValue.text = "${value.toInt()}%"
        }
    }

    private fun refreshPermissionBanner() {
        val hasPermission = NotificationHelper.hasNotificationPermission(this)
        permissionBanner.visibility = if (hasPermission) View.GONE else View.VISIBLE
    }

    private fun requestOrOpenNotificationSettings() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            !shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS)
        ) {
            requestPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            return
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            requestPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
        } else {
            openAppNotificationSettings()
        }
    }

    private fun openAppNotificationSettings() {
        val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
            }
        } else {
            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName"))
        }
        startActivity(intent)
    }

    private fun loadData() = lifecycleScope.launch {
        progress.visibility = View.VISIBLE
        contentScroll.visibility = View.GONE
        try {
            val api = ApiClient.service(this@AlertSettingsActivity)
            val (settings, amenityList) = coroutineScope {
                val s = async { api.alertSettings().data }
                val a = async { runCatching { api.amenities().data.orEmpty() }.getOrDefault(emptyList()) }
                s.await() to a.await()
            }
            amenities = amenityList.ifEmpty { defaultAmenitiesFallback() }
            buildAmenityChips()
            if (settings != null) {
                bindSettings(settings)
            }
            progress.visibility = View.GONE
            contentScroll.visibility = View.VISIBLE
        } catch (e: Exception) {
            progress.visibility = View.GONE
            toast(e.friendlyErrorMessage("Không tải được cài đặt thông báo."))
        }
    }

    private fun buildAmenityChips() {
        chipGroupAmenities.removeAllViews()
        amenityChips.clear()
        for (amenity in amenities) {
            val chip = Chip(this).apply {
                text = amenity.name
                isCheckable = true
                isCheckedIconVisible = true
                setChipBackgroundColorResource(R.color.surface)
                chipStrokeWidth = resources.displayMetrics.density
                chipStrokeColor = ContextCompat.getColorStateList(this@AlertSettingsActivity, R.color.border)
            }
            amenityChips[amenity.id] = chip
            chipGroupAmenities.addView(chip)
        }
    }

    private fun bindSettings(settings: AlertSettings) {
        switchEnabled.isChecked = settings.enabled
        tvDailyQuota.text = "Hôm nay đã nhận ${settings.todayMatchCount}/${settings.dailyLimit} thông báo gợi ý"

        selectedDistrict = settings.customDistrict
        inputCustomDistrict.setText(settings.customDistrict ?: AUTO_DISTRICT_LABEL, false)
        etMaxPrice.setText(settings.customMaxPrice?.toString().orEmpty())

        val selectedIds = settings.customAmenities.toSet()
        amenityChips.forEach { (id, chip) -> chip.isChecked = selectedIds.contains(id) }

        val score = settings.minMatchScore.coerceIn(50, 95)
        val snapped = ((score + 2) / 5) * 5
        sliderMinScore.value = snapped.toFloat().coerceIn(50f, 95f)
        tvMinScoreValue.text = "${sliderMinScore.value.toInt()}%"

        bindLearnedPreferences(settings.learnedPreferences)
    }

    private fun bindLearnedPreferences(pref: LearnedPreferences) {
        learnedChipsGroup.removeAllViews()
        if (pref.sampleCount <= 0 || pref.summaryText.isNullOrBlank()) {
            tvLearnedSummary.text = "Chưa có đủ dữ liệu hành vi tìm phòng"
            tvLearnedHint.text = "Hãy tìm kiếm, xem chi tiết hoặc lưu yêu thích vài phòng — hệ thống sẽ tự nhận biết khu vực và tầm giá bạn thích."
            return
        }

        tvLearnedSummary.text = "Hệ thống nhận thấy bạn quan tâm: ${pref.summaryText}"
        tvLearnedHint.text = "Tổng hợp tự động từ ${pref.sampleCount} lượt tìm kiếm, xem phòng, lưu tim và đặt lịch gần nhất."

        val tags = buildList {
            pref.topDistricts.forEach(::add)
            if (pref.minSuggestedPrice != null && pref.maxSuggestedPrice != null) {
                add("${pref.minSuggestedPrice.compactMoney()} – ${pref.maxSuggestedPrice.compactMoney()}")
            }
            pref.topAmenityIds.mapNotNull { id -> amenities.find { it.id == id }?.name }.forEach(::add)
        }
        tags.distinct().take(6).forEach { label ->
            val chip = Chip(this).apply {
                text = label
                isClickable = false
                isCheckable = false
                setChipBackgroundColorResource(R.color.primary_soft)
                setTextColor(ContextCompat.getColor(this@AlertSettingsActivity, R.color.primary_dark))
            }
            learnedChipsGroup.addView(chip)
        }
    }

    private fun resetCustomCriteria() {
        selectedDistrict = null
        inputCustomDistrict.setText(AUTO_DISTRICT_LABEL, false)
        etMaxPrice.setText("")
        amenityChips.values.forEach { it.isChecked = false }
        sliderMinScore.value = 75f
        tvMinScoreValue.text = "75%"
        toast("Đã đặt lại về chế độ tự học theo hành vi.")
    }

    private fun collectUpdateRequest(): AlertSettingsUpdateRequest? {
        val maxPriceRaw = etMaxPrice.text?.toString()?.trim().orEmpty()
        val maxPrice = if (maxPriceRaw.isEmpty()) {
            null
        } else {
            val parsed = maxPriceRaw.toLongOrNull()
            if (parsed == null || parsed <= 0L) {
                toast("Giá tối đa không hợp lệ.")
                return null
            }
            parsed
        }
        val selectedAmenities = amenityChips
            .filterValues { it.isChecked }
            .keys
            .toList()
        return AlertSettingsUpdateRequest(
            enabled = switchEnabled.isChecked,
            minMatchScore = sliderMinScore.value.toInt(),
            customDistrict = selectedDistrict,
            customMaxPrice = maxPrice,
            customAmenities = selectedAmenities
        )
    }

    private fun saveSettings(onSaved: (() -> Unit)? = null) {
        val payload = collectUpdateRequest() ?: return
        btnSave.isEnabled = false
        btnScanNow.isEnabled = false
        lifecycleScope.launch {
            try {
                val res = ApiClient.service(this@AlertSettingsActivity).updateAlertSettings(payload)
                val updated = res.data
                if (res.success && updated != null) {
                    bindSettings(updated)
                    if (updated.enabled) {
                        RoomMatchWorker.schedulePeriodic(this@AlertSettingsActivity)
                        FcmTokenManager.syncTokenIfAvailable(this@AlertSettingsActivity)
                    } else {
                        RoomMatchWorker.cancelAll(this@AlertSettingsActivity)
                    }
                    if (onSaved == null) {
                        toast(res.message.ifBlank { "Đã lưu cài đặt thông báo." })
                    } else {
                        onSaved()
                    }
                } else {
                    toast(res.message.ifBlank { "Không lưu được cài đặt." })
                }
            } catch (e: Exception) {
                toast(e.friendlyErrorMessage("Không lưu được cài đặt."))
            } finally {
                btnSave.isEnabled = true
                btnScanNow.isEnabled = true
            }
        }
    }

    private fun saveAndScanNow() {
        if (!NotificationHelper.hasNotificationPermission(this)) {
            requestOrOpenNotificationSettings()
            return
        }
        if (!switchEnabled.isChecked) {
            switchEnabled.isChecked = true
        }
        saveSettings {
            NotificationHelper.ensureChannel(this)
            toast("Đang chạy luồng ngầm quét phòng phù hợp...")
            val workId = RoomMatchWorker.triggerImmediateScan(this, forceScan = true)
            WorkManager.getInstance(this)
                .getWorkInfoByIdLiveData(workId)
                .observe(this) { info ->
                    if (info == null || !info.state.isFinished) return@observe
                    when (info.state) {
                        WorkInfo.State.SUCCEEDED -> {
                            val count = info.outputData.getInt(RoomMatchWorker.KEY_NOTIFIED_COUNT, 0)
                            if (count > 0) {
                                toast("Đã tìm thấy và đẩy $count thông báo phòng phù hợp!")
                            } else {
                                toast("Quét xong: hiện chưa có phòng phù hợp mới.")
                            }
                            loadData()
                        }
                        WorkInfo.State.FAILED -> toast("Quét phòng ngầm gặp lỗi mạng, thử lại sau.")
                        else -> Unit
                    }
                }
        }
    }

    private fun defaultAmenitiesFallback() = listOf(
        Amenity(1, "Wi-Fi", "wifi"),
        Amenity(2, "Máy lạnh", "ac"),
        Amenity(3, "Gác lửng", "stairs"),
        Amenity(4, "Bãi xe", "parking"),
        Amenity(5, "Camera an ninh", "camera"),
        Amenity(6, "Máy giặt", "washer")
    )

    companion object {
        private const val AUTO_DISTRICT_LABEL = "Tự động theo lịch sử"
    }
}
