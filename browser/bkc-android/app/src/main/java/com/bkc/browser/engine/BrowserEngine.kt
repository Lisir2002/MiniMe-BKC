package com.bkc.browser.engine

import android.content.Context
import android.view.View

/**
 * 引擎抽象层：UI 与具体浏览器引擎之间的唯一契约。
 *
 * 设计意图：Activity 只依赖本接口，不直接 import 任何 GeckoView 类型。
 * 当前实现 [GeckoEngine] 对接 BKC 内核（GeckoView AAR）；未来若要更换
 * 引擎实现，只需替换注入的实例，UI 层无需改动。
 */
interface BrowserEngine {

    /** 引擎提供的原生视图（加载到 Activity 的内容容器）。 */
    val view: View

    /**
     * 创建一个可独立加载页面的会话（对应一个标签）。
     * @param privateMode 是否隐私会话。内核（GeckoView）的 private mode 只能在
     *   创建 session 时通过 GeckoSessionSettings 设定，open() 后不可切换。
     */
    fun createSession(privateMode: Boolean = false): EngineSession

    /** 把某个会话挂到可见视图上（标签切换时调用）。 */
    fun attach(session: EngineSession)

    /**
     * 抓取当前可见页面的缩略图（缩放小图，避免全屏原图撑爆缓存）。
     * 异步回调；失败时 callback 收到 null。
     *
     * @param tabId 发起抓取时的目标标签 id。异步回调期间可能已切换到别的标签，
     *   调用方凭此 id 校验回调是否仍属于目标标签，避免把 A 的截图存到 B 名下。
     */
    fun captureThumbnail(tabId: Long, callback: (android.graphics.Bitmap?) -> Unit) {}

    /** 释放引擎持有的全局资源。 */
    fun shutdown()

    /** 引擎是否已关闭（划掉任务后若为同一进程重开，需据此重建 runtime）。 */
    val isShutdown: Boolean get() = false

    /**
     * 暂停所有会话正在播放的媒体。App 进入后台时调用，
     * 避免主进程退出后音频子进程成为“孤儿”继续出声。
     */
    fun pauseAllMedia() {}

    /**
     * 设置所有会话的激活状态。后台设 false（ GeckoView 会挂起渲染与媒体、释放资源），
     * 回到前台设 true。默认空实现，方便未来替换引擎时按需覆盖。
     */
    fun setSessionsActive(active: Boolean) {}

    companion object {
        /** 默认主页（内建起始页，不依赖网络）。 */
        const val HOME_URI = "about:home"
    }
}

/**
 * 单个标签会话的抽象。每个标签持有自己的 EngineSession，
 * 会话之间浏览状态（历史栈、DOM、JS 上下文）互相隔离。
 */
interface EngineSession {

    /** 加载一个 URI。 */
    fun loadUri(uri: String)

    /** 加载内建首页 HTML（避免超长 data URI 造成 GeckoView 白屏/闪退）。 */
    fun loadHome(html: String) {}

    /** 后退；返回是否可继续后退由 [canGoBack] 反映。 */
    fun goBack()

    fun goForward()
    fun reload()
    fun stop()

    val canGoBack: Boolean
    val canGoForward: Boolean

    /** 当前地址（由导航委托更新）。 */
    val uri: String

    /** 是否为隐私（无痕）会话。 */
    val isPrivate: Boolean get() = false

    /** 页面标题（由内容委托更新）。 */
    val title: String

    /** 注册会话事件监听（可注册多个，互不覆盖）。 */
    fun addListener(listener: SessionListener)

    /** 会话销毁时释放资源。 */
    fun close()
}

/**
 * 会话事件：导航、标题、进度。UI 据此更新地址栏与进度条。
 * 全部回调在主线程触发。
 */
interface SessionListener {
    fun onLocationChange(uri: String) {}
    fun onTitleChange(title: String) {}
    fun onPageStart(uri: String) {}
    fun onPageStop(success: Boolean) {}
    fun onProgress(progress: Int) {}
    fun onCanGoBackChanged(canGoBack: Boolean) {}
    fun onCanGoForwardChanged(canGoForward: Boolean) {}
    /** 页面请求以 target="_blank" 等新窗口方式打开链接。壳层应在当前标签打开，避免点击无响应。 */
    fun onNewTabRequested(uri: String) {}
}

/** 引擎工厂：由 Application 注入具体实现。 */
fun interface EngineFactory {
    fun create(context: Context): BrowserEngine
}
