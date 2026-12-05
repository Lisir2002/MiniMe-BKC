/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { DelayedInit } from "resource://gre/modules/DelayedInit.sys.mjs";
import { GeckoViewUtils } from "resource://gre/modules/GeckoViewUtils.sys.mjs";

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  ActorManagerParent: "resource://gre/modules/ActorManagerParent.sys.mjs",
  DoHController: "moz-src:///toolkit/components/doh/DoHController.sys.mjs",
  EventDispatcher: "resource://gre/modules/Messaging.sys.mjs",
  PdfJs: "resource://pdf.js/PdfJs.sys.mjs",
  GeckoViewPreferences:
    "moz-src:///mobile/shared/components/geckoview/GeckoViewPreferences.sys.mjs",
});

const { debug, warn } = GeckoViewUtils.initLogging("Startup");

// BKC 诊断自举（不依赖任何后续模块）：本模块一被加载就留下痕迹，
// 用于区分“GeckoViewStartup 没被加载”与“诊断模块加载失败”。
try {
  Services.prefs.setCharPref("bkc.diag.startupModuleLoaded", "rc16");
} catch (e) {}

// 内联自检是否已安装（父进程只装一次）。
let bkcInlineDiagInstalled = false;

/**
 * 内联自检：完全不依赖 BKCDiagnostics 模块，直接读内核真实 pref 并写回
 * bkc.diag.*。目的有两个：
 *   1. 即使诊断模块加载失败，诊断页也永远有真实数据可看；
 *   2. App 点“重新自检”时会重新读取，能反映 App 后写入的门控值
 *      （BkcCapabilities 是带重试的，可能晚于内核启动才写成功）。
 */
function runBkcInlineCheck() {
  try {
    const prefs = Services.prefs;
    const get = name => {
      try {
        return prefs.getBoolPref(name, false);
      } catch (e) {
        return false;
      }
    };
    const put = (name, value) => {
      try {
        prefs.setBoolPref("bkc.diag." + name, !!value);
      } catch (e) {}
    };
    put("jspi", get("javascript.options.wasm_js_promise_integration"));
    put("sandboxEnabled", get("bkc.sandbox.enabled"));
    put("fileChannel", get("bkc.sandbox.content.fileChannel.enabled"));
    put("agent", get("bkc.sandbox.agent.enabled"));
    put("collectorDom", get("bkc.collector.dom.enabled"));
    put("collectorAdShield", get("bkc.collector.adShield.enabled"));
    put("collectorDirectLinks", get("bkc.collector.directLinks.enabled"));
    try {
      prefs.setCharPref("bkc.diag.inlineCheck", "rc16");
    } catch (e) {}
  } catch (e) {}
}

/**
 * 内联兜底：诊断模块加载失败时，直接把 BKC 采集器 actor 注册到 GeckoView，
 * 保证“能力本身仍然可用”，而不是因为一个诊断文件的加载问题让能力一起失效。
 */
function registerBkcActorsInline() {
  const bkcActors = {
    BKCVirtualList: {
      parent: {
        esModuleURI:
          "moz-src:///toolkit/components/bkc-collector/content/BKCVirtualListParent.sys.mjs",
      },
      child: {
        esModuleURI:
          "moz-src:///toolkit/components/bkc-collector/content/BKCVirtualListChild.sys.mjs",
      },
      includeChrome: true,
      allFrames: true,
      remoteTypes: ["web", "privilegedabout", "extension"],
      enablePreference: "bkc.collector.dom.enabled",
    },
    BKCDOMEvent: {
      parent: {
        esModuleURI:
          "moz-src:///toolkit/components/bkc-collector/content/BKCDOMEventParent.sys.mjs",
      },
      child: {
        esModuleURI:
          "moz-src:///toolkit/components/bkc-collector/content/BKCDOMEventChild.sys.mjs",
        events: { click: {}, submit: {}, change: {}, input: {} },
      },
      includeChrome: true,
      allFrames: true,
      remoteTypes: ["web", "privilegedabout", "extension"],
      enablePreference: "bkc.collector.dom.enabled",
    },
    BKCDirectLink: {
      parent: {
        esModuleURI:
          "moz-src:///toolkit/components/bkc-collector/content/BKCDirectLinkParent.sys.mjs",
      },
      child: {
        esModuleURI:
          "moz-src:///toolkit/components/bkc-collector/content/BKCDirectLinkChild.sys.mjs",
      },
      includeChrome: true,
      allFrames: true,
      remoteTypes: ["web", "privilegedabout", "extension"],
      enablePreference: "bkc.collector.dom.enabled",
    },
    BKCAdShield: {
      parent: {
        esModuleURI:
          "moz-src:///toolkit/components/bkc-collector/content/BKCAdShieldParent.sys.mjs",
      },
      child: {
        esModuleURI:
          "moz-src:///toolkit/components/bkc-collector/content/BKCAdShieldChild.sys.mjs",
      },
      includeChrome: true,
      allFrames: true,
      remoteTypes: ["web", "privilegedabout", "extension"],
      enablePreference: "bkc.collector.adShield.enabled",
    },
    BKCResourceProbe: {
      parent: {
        esModuleURI:
          "moz-src:///toolkit/components/bkc-collector/content/BKCResourceProbeParent.sys.mjs",
      },
      child: {
        esModuleURI:
          "moz-src:///toolkit/components/bkc-collector/content/BKCResourceProbeChild.sys.mjs",
        events: {
          DOMContentLoaded: { mozSystemGroup: true },
          pageshow: { mozSystemGroup: true },
        },
      },
      includeChrome: true,
      allFrames: false,
      remoteTypes: ["web", "privilegedabout", "extension"],
    },
  };
  try {
    lazy.ActorManagerParent.addJSWindowActors(bkcActors);
    try {
      Services.prefs.setBoolPref("bkc.diag.actorRegistered", true);
    } catch (e) {}
  } catch (e) {
    const msg = String((e && e.message) || e);
    const already = /already|duplicate|exist/i.test(msg);
    try {
      Services.prefs.setBoolPref("bkc.diag.actorRegistered", already);
      Services.prefs.setCharPref(
        "bkc.diag.actorRegisterError",
        "inline: " + msg.slice(0, 300)
      );
    } catch (e2) {}
  }
}
function installBkcInlineDiag() {
  if (bkcInlineDiagInstalled) {
    return;
  }
  bkcInlineDiagInstalled = true;
  runBkcInlineCheck();
  try {
    Services.prefs.addObserver("bkc.diag.trigger", {
      observe(subject, topic, prefName) {
        if (prefName !== "bkc.diag.trigger") {
          return;
        }
        // 只在被置为 true 时响应，避免 set false 再次回调形成抖动。
        let triggered = false;
        try {
          triggered = Services.prefs.getBoolPref("bkc.diag.trigger", false);
        } catch (e) {}
        if (!triggered) {
          return;
        }
        try {
          Services.prefs.setBoolPref("bkc.diag.trigger", false);
        } catch (e) {}
        runBkcInlineCheck();
      },
    });
  } catch (e) {}
}

function InitLater(fn, object, name) {
  return DelayedInit.schedule(fn, object, name, 15000 /* 15s max wait */);
}

const JSPROCESSACTORS = {
  GeckoViewPermissionProcess: {
    parent: {
      esModuleURI:
        "resource:///actors/GeckoViewPermissionProcessParent.sys.mjs",
    },
    child: {
      esModuleURI: "resource:///actors/GeckoViewPermissionProcessChild.sys.mjs",
      observers: [
        "getUserMedia:ask-device-permission",
        "getUserMedia:request",
        "recording-device-events",
        "PeerConnection:request",
      ],
    },
    safeForUntrustedWebProcess: true,
  },
  GeckoViewPush: {
    parent: {
      esModuleURI: "resource:///actors/GeckoViewPushParent.sys.mjs",
    },
    includeParent: true,
    safeForUntrustedWebProcess: true,
  },
};

const JSWINDOWACTORS = {
  LoadURIDelegate: {
    parent: {
      esModuleURI: "resource:///actors/LoadURIDelegateParent.sys.mjs",
    },
    child: {
      esModuleURI: "resource:///actors/LoadURIDelegateChild.sys.mjs",
    },
    messageManagerGroups: ["browsers"],
    safeForUntrustedWebProcess: true,
  },
  GeckoViewPermission: {
    parent: {
      esModuleURI: "resource:///actors/GeckoViewPermissionParent.sys.mjs",
    },
    child: {
      esModuleURI: "resource:///actors/GeckoViewPermissionChild.sys.mjs",
    },
    allFrames: true,
    includeChrome: true,
    safeForUntrustedWebProcess: true,
  },
  GeckoViewPrompt: {
    parent: {
      esModuleURI: "resource:///actors/GeckoViewPromptParent.sys.mjs",
    },
    child: {
      esModuleURI: "resource:///actors/GeckoViewPromptChild.sys.mjs",
      events: {
        click: { capture: false, mozSystemGroup: true },
        mozshowdropdown: {},
        "mozshowdropdown-sourcetouch": {},
        MozOpenDateTimePicker: {},
        DOMPopupBlocked: { capture: false, mozSystemGroup: true },
        DOMRedirectBlocked: { capture: false, mozSystemGroup: true },
      },
    },
    allFrames: true,
    messageManagerGroups: ["browsers"],
    safeForUntrustedWebProcess: true,
  },
  GeckoViewFormValidation: {
    child: {
      esModuleURI: "resource:///actors/GeckoViewFormValidationChild.sys.mjs",
      events: {
        MozInvalidForm: {},
      },
    },
    allFrames: true,
    messageManagerGroups: ["browsers"],
    safeForUntrustedWebProcess: true,
  },
  GeckoViewPdfJs: {
    parent: {
      esModuleURI: "resource://pdf.js/GeckoViewPdfJsParent.sys.mjs",
    },
    child: {
      esModuleURI: "resource://pdf.js/GeckoViewPdfJsChild.sys.mjs",
    },
    allFrames: true,
    safeForUntrustedWebProcess: true,
  },
};

export class GeckoViewStartup {
  // Set while an ACCESS_LOCAL_NETWORK request is in flight. necko already asks
  // only once per foreground cycle, but the app being foregrounded resets that
  // while a prompt may still be up, so this stops a second overlapping request:
  // getAppPermissions() has no in-flight deduplication of its own.
  #localNetworkPermissionPending = false;

  /**
   * Asks the app to request the OS ACCESS_LOCAL_NETWORK permission, in response
   * to networking being about to connect to the local network. Fire and forget:
   * the connection that triggered this is not waiting on the answer, it will
   * fail if the permission is missing and the user can retry once granted.
   *
   * The answer is reported back to necko so it stops asking while the permission
   * is held.
   */
  async #requestLocalNetworkPermission() {
    // See: http://developer.android.com/reference/android/Manifest.permission.html
    const PERM_ACCESS_LOCAL_NETWORK = "android.permission.ACCESS_LOCAL_NETWORK";

    if (this.#localNetworkPermissionPending) {
      return;
    }
    this.#localNetworkPermissionPending = true;

    let granted = false;
    try {
      const window = Services.wm.getMostRecentWindow("navigator:geckoview");
      const actor = window?.browsingContext?.currentWindowGlobal?.getActor(
        "GeckoViewPermission"
      );
      // Already-granted permissions resolve without showing a prompt, so this
      // doubles as the check that tells necko to stop asking.
      granted = !!(await actor?.getAppPermissions([PERM_ACCESS_LOCAL_NETWORK]));
    } catch (error) {
      warn`Error requesting local network permission: ${error}`;
    } finally {
      this.#localNetworkPermissionPending = false;
      Services.obs.notifyObservers(
        null,
        "network:local-network-permission-result",
        granted ? "granted" : "denied"
      );
    }
  }

  /* ----------  nsIObserver  ---------- */
  observe(aSubject, aTopic) {
    debug`observe: ${aTopic}`;
    switch (aTopic) {
      case "content-process-ready-for-script":
      case "app-startup": {
        GeckoViewUtils.addLazyGetter(this, "GeckoViewConsole", {
          module: "resource://gre/modules/GeckoViewConsole.sys.mjs",
        });

        GeckoViewUtils.addLazyGetter(this, "GeckoViewStorageController", {
          module: "resource://gre/modules/GeckoViewStorageController.sys.mjs",
          ged: [
            "GeckoView:ClearData",
            "GeckoView:ClearSessionContextData",
            "GeckoView:ClearHostData",
            "GeckoView:ClearBaseDomainData",
            "GeckoView:GetAllPermissions",
            "GeckoView:GetPermissionsByURI",
            "GeckoView:SetPermission",
            "GeckoView:SetPermissionByURI",
          ],
        });

        GeckoViewUtils.addLazyGetter(this, "GeckoViewTrackingDB", {
          module: "resource://gre/modules/GeckoViewTrackingDB.sys.mjs",
          ged: [
            "GeckoView:TrackingDB:GetEventsByDateRange",
            "GeckoView:TrackingDB:SumAllEvents",
            "GeckoView:TrackingDB:GetEarliestRecordedDate",
            "GeckoView:TrackingDB:ClearAll",
          ],
        });

        GeckoViewUtils.addLazyGetter(this, "GeckoViewPushController", {
          module: "resource://gre/modules/GeckoViewPushController.sys.mjs",
          ged: ["GeckoView:PushEvent", "GeckoView:PushSubscriptionChanged"],
        });

        GeckoViewUtils.addLazyPrefObserver(
          {
            name: "geckoview.console.enabled",
            default: false,
          },
          {
            handler: _ => this.GeckoViewConsole,
          }
        );

        // Parent process only
        if (
          Services.appinfo.processType == Services.appinfo.PROCESS_TYPE_DEFAULT
        ) {
          lazy.ActorManagerParent.addJSWindowActors(JSWINDOWACTORS);
          lazy.ActorManagerParent.addJSProcessActors(JSPROCESSACTORS);

          // BKC 诊断自举：不依赖任何模块，先证明父进程 startup 确实走到了这里。
          // 若诊断页连 startupSeen 都读不到，问题在启动钩子本身；
          // 若 startupSeen 有值而 initCalled 没有，问题在诊断模块。
          try {
            Services.prefs.setBoolPref("bkc.diag.startupSeen", true);
            Services.prefs.setCharPref("bkc.diag.startupStage", "parent-startup");
          } catch (e) {}

          // 先装内联自检：它不依赖任何模块，保证诊断页始终有真实数据。
          installBkcInlineDiag();

          // BKC 内核能力：注册采集器 actor + 运行时自检（结果写入 bkc.diag.*
          // pref 供 App 诊断页读回）。这里用显式 import 而不是 lazy getter，
          // 一旦加载失败就把原始错误写进 bkc.diag.loadError，App 可直接展示，
          // 不再出现“全是未知、但不知道为什么”的盲区。
          //
          // 双路径回退：优先 resource://gre/modules/（omni.ja 的 modules/ 目录，
          // 最稳定），失败再退 moz-src://（源码树布局）。任一成功都会记录
          // bkc.diag.loadVia，便于长期确认运行时用的是哪一份。
          let bkcDiag = null;
          let bkcErrText = "";
          try {
            bkcDiag = ChromeUtils.importESModule(
              "resource://gre/modules/BKCDiagnostics.sys.mjs",
              { global: "current" }
            );
            try {
              Services.prefs.setCharPref("bkc.diag.loadVia", "resource");
            } catch (e) {}
          } catch (e) {
            bkcErrText = "resource: " + String((e && e.message) || e);
            try {
              bkcDiag = ChromeUtils.importESModule(
                "moz-src:///toolkit/components/bkc-sandbox/BKCDiagnostics.sys.mjs",
                { global: "current" }
              );
              try {
                Services.prefs.setCharPref("bkc.diag.loadVia", "moz-src");
              } catch (e2) {}
            } catch (e3) {
              bkcErrText +=
                " | moz-src: " + String((e3 && e3.message) || e3);
            }
          }

          if (bkcDiag) {
            try {
              bkcDiag.init();
              try {
                Services.prefs.setCharPref("bkc.diag.loadError", "");
              } catch (e) {}
            } catch (e) {
              const initErr = "init: " + String((e && e.message) || e);
              try {
                Services.prefs.setCharPref("bkc.diag.loadError", initErr);
              } catch (e2) {}
              warn`BKC diagnostics init failed: ${e}`;
            }
          } else {
            // 模块加载失败：至少把采集器 actor 内联注册上，保证能力可用。
            registerBkcActorsInline();
            try {
              Services.prefs.setCharPref(
                "bkc.diag.loadError",
                bkcErrText.slice(0, 400)
              );
            } catch (e) {}
            warn`BKC diagnostics module load failed: ${bkcErrText}`;
          }

          GeckoViewUtils.addLazyGetter(this, "GeckoViewSessionStore", {
            module: "resource://gre/modules/GeckoViewSessionStore.sys.mjs",
            observers: [
              "browsing-context-did-set-embedder",
              "browsing-context-discarded",
            ],
          });

          GeckoViewUtils.addLazyGetter(this, "GeckoViewWebExtension", {
            module: "resource://gre/modules/GeckoViewWebExtension.sys.mjs",
            ged: [
              "GeckoView:ActionDelegate:Attached",
              "GeckoView:BrowserAction:Click",
              "GeckoView:PageAction:Click",
              "GeckoView:RegisterWebExtension",
              "GeckoView:UnregisterWebExtension",
              "GeckoView:WebExtension:CancelInstall",
              "GeckoView:WebExtension:Disable",
              "GeckoView:WebExtension:Enable",
              "GeckoView:WebExtension:EnsureBuiltIn",
              "GeckoView:WebExtension:Get",
              "GeckoView:WebExtension:Install",
              "GeckoView:WebExtension:InstallBuiltIn",
              "GeckoView:WebExtension:List",
              "GeckoView:WebExtension:PortDisconnect",
              "GeckoView:WebExtension:PortMessageFromApp",
              "GeckoView:WebExtension:SetPBAllowed",
              "GeckoView:WebExtension:AddOptionalPermissions",
              "GeckoView:WebExtension:RemoveOptionalPermissions",
              "GeckoView:WebExtension:Uninstall",
              "GeckoView:WebExtension:Update",
              "GeckoView:WebExtension:EnableProcessSpawning",
              "GeckoView:WebExtension:DisableProcessSpawning",
            ],
            observers: [
              "devtools-installed-addon",
              "testing-installed-addon",
              "testing-uninstalled-addon",
            ],
          });

          GeckoViewUtils.addLazyGetter(this, "GeckoViewIPProtection", {
            module: "resource://gre/modules/GeckoViewIPProtection.sys.mjs",
            ged: [
              "GeckoView:IPProtection:Init",
              "GeckoView:IPProtection:Uninit",
              "GeckoView:IPProtection:AuthStateChanged",
              "GeckoView:IPProtection:IPProtectionService:GetState",
              "GeckoView:IPProtection:IPPProxyManager:GetState",
              "GeckoView:IPProtection:Activate",
              "GeckoView:IPProtection:Deactivate",
              "GeckoView:IPProtection:Enroll",
              "GeckoView:IPProtection:RefreshUsage",
              "GeckoView:IPProtection:ServerList:GetCountryList",
            ],
          });

          GeckoViewUtils.addLazyGetter(this, "ChildCrashHandler", {
            module: "resource://gre/modules/ChildCrashHandler.sys.mjs",
            observers: [
              "compositor:process-aborted",
              "gmp-plugin-crash",
              "ipc:content-created",
              "ipc:content-shutdown",
              "process-type-set",
            ],
          });

          lazy.EventDispatcher.instance.registerListener(this, [
            "GeckoView:StorageDelegate:Attached",
            "GeckoView:CrashPullController.Delegate:Attached",
          ]);

          // We don't register this using the LazyGetter because it needs to be
          // ready before the first call to the listener is received. The global
          // EventDispatcher instance is only available in the parent process, so
          // this must stay within the parent-process guard.
          lazy.EventDispatcher.instance.registerListener(
            lazy.GeckoViewPreferences,
            [
              "GeckoView:Preferences:GetPref",
              "GeckoView:Preferences:SetPref",
              "GeckoView:Preferences:ClearPref",
              "GeckoView:Preferences:RegisterObserver",
              "GeckoView:Preferences:UnregisterObserver",
            ]
          );
        }

        GeckoViewUtils.addLazyGetter(this, "GeckoViewAIFeatures", {
          module: "resource://gre/modules/GeckoViewAIFeatures.sys.mjs",
          ged: [
            "GeckoView:AIFeature:ListFeatures",
            "GeckoView:AIFeature:SetEnabled",
            "GeckoView:AIFeature:MakeAvailable",
          ],
        });

        GeckoViewUtils.addLazyGetter(this, "GeckoViewTranslationsSettings", {
          module: "resource://gre/modules/GeckoViewTranslations.sys.mjs",
          ged: [
            "GeckoView:Translations:IsTranslationEngineSupported",
            "GeckoView:Translations:PreferredLanguages",
            "GeckoView:Translations:ManageModel",
            "GeckoView:Translations:TranslationInformation",
            "GeckoView:Translations:ModelInformation",
            "GeckoView:Translations:GetLanguageSetting",
            "GeckoView:Translations:GetLanguageSettings",
            "GeckoView:Translations:SetLanguageSettings",
            "GeckoView:Translations:GetNeverTranslateSpecifiedSites",
            "GeckoView:Translations:SetNeverTranslateSpecifiedSite",
            "GeckoView:Translations:GetTranslateDownloadSize",
          ],
        });

        GeckoViewUtils.addLazyGetter(this, "GeckoViewPageExtractor", {
          module: "resource://gre/modules/GeckoViewPageExtractor.sys.mjs",
          ged: ["GeckoView:PageExtractor:GetTextContent"],
        });

        GeckoViewUtils.addLazyGetter(this, "GeckoViewAutofillRuntime", {
          module: "resource://gre/modules/GeckoViewAutofill.sys.mjs",
          ged: ["GeckoView:Autofill:GetAddressStructure"],
        });

        break;
      }

      case "profile-after-change": {
        GeckoViewUtils.addLazyGetter(this, "GeckoViewRemoteDebugger", {
          module: "resource://gre/modules/GeckoViewRemoteDebugger.sys.mjs",
          init: gvrd => gvrd.onInit(),
        });

        GeckoViewUtils.addLazyPrefObserver(
          {
            name: "devtools.debugger.remote-enabled",
            default: false,
          },
          {
            handler: _ => this.GeckoViewRemoteDebugger,
          }
        );

        // Initialize the cookie service early so the DB is loaded by
        // the time we make the first HTTP request. Skip in xpcshell tests,
        // which expect to control when (and against which DB file) the
        // cookie service first opens the database.
        if (!Services.env.exists("XPCSHELL_TEST_PROFILE_DIR")) {
          Services.cookies;
        }

        GeckoViewUtils.addLazyGetter(this, "DownloadTracker", {
          module: "resource://gre/modules/GeckoViewWebExtension.sys.mjs",
          ged: ["GeckoView:WebExtension:DownloadChanged"],
        });

        // Listen for global EventDispatcher messages
        lazy.EventDispatcher.instance.registerListener(this, [
          "GeckoView:ResetUserPrefs",
          "GeckoView:SetDefaultPrefs",
          "GeckoView:SetLocale",
          "GeckoView:InitialForeground",
        ]);

        Services.obs.addObserver(this, "browser-idle-startup-tasks-finished");
        Services.obs.addObserver(this, "handlersvc-store-initialized");
        Services.obs.addObserver(
          this,
          "network:request-local-network-permission"
        );

        Services.obs.notifyObservers(null, "geckoview-startup-complete");
        break;
      }
      case "network:request-local-network-permission": {
        this.#requestLocalNetworkPermission();
        break;
      }
      case "browser-idle-startup-tasks-finished": {
        // TODO bug 1730026: when an alternative is introduced that runs once,
        // replace this observer topic with that alternative.
        // This only needs to happen once during startup.
        Services.obs.removeObserver(this, aTopic);
        // Notify the start up crash tracker that the browser has successfully
        // started up so the startup cache isn't rebuilt on next startup.
        Services.startup.trackStartupCrashEnd();
        break;
      }
      case "handlersvc-store-initialized": {
        // Initialize PdfJs when running in-process and remote. This only
        // happens once since PdfJs registers global hooks. If the PdfJs
        // extension is installed the init method below will be overridden
        // leaving initialization to the extension.
        // parent only: configure default prefs, set up pref observers, register
        // pdf content handler, and initializes parent side message manager
        // shim for privileged api access.
        try {
          lazy.PdfJs.init(this._isNewProfile);
        } catch {}
        break;
      }
    }
  }

  onEvent(aEvent, aData) {
    debug`onEvent ${aEvent}`;

    switch (aEvent) {
      case "GeckoView:InitialForeground": {
        // ExtensionProcessCrashObserver observes this topic to determine when
        // the app goes into the foreground for the first time. This could be useful
        // when the app is initially created in the background because, in this case,
        // the "application-foreground" topic isn't notified when the application is
        // moved into the foreground later. That is because "application-foreground"
        // is only going to be notified when the application was first paused.
        Services.obs.notifyObservers(null, "geckoview-initial-foreground");

        // This pref is set when during GeckoEngine initialization
        // and holds the value of FxNimbus.doh.autoselect-enabled (see nimbus.fml.yaml)
        // We check it here insead of using GeckoViewUtils.addLazyPrefObserver
        // because GeckoView:ResetUserPrefs also clears it during startup.
        if (
          Services.prefs.getBoolPref("network.android_doh.autoselect_enabled")
        ) {
          debug`init DoH controller`;
          lazy.DoHController.init();
        } else {
          // When the autoselect isn't enabled, these prefs should be
          // cleared. Otherwise doh-rollout.mode will override
          // network.trr.mode forever as DoHController isn't running.
          debug`cleanup DoH prefs`;
          lazy.DoHController.cleanupPrefs();
        }

        break;
      }
      case "GeckoView:ResetUserPrefs": {
        for (const name of aData.names) {
          Services.prefs.clearUserPref(name);
        }
        break;
      }
      case "GeckoView:SetDefaultPrefs": {
        const prefs = Services.prefs.getDefaultBranch("");
        for (const [name, value] of Object.entries(aData)) {
          try {
            switch (typeof value) {
              case "string":
                prefs.setStringPref(name, value);
                break;
              case "number":
                prefs.setIntPref(name, value);
                break;
              case "boolean":
                prefs.setBoolPref(name, value);
                break;
              default:
                throw new Error(
                  `Can't set ${name} to ${value}. Type ${typeof value} is not supported.`
                );
            }
          } catch (e) {
            warn`Failed to set preference ${name}: ${e}`;
          }
        }
        break;
      }
      case "GeckoView:SetLocale": {
        if (aData.requestedLocales) {
          Services.locale.requestedLocales = aData.requestedLocales;
        }
        const pls = Cc["@mozilla.org/pref-localizedstring;1"].createInstance(
          Ci.nsIPrefLocalizedString
        );
        pls.data = aData.acceptLanguages;
        Services.prefs.setComplexValue(
          "intl.accept_languages",
          Ci.nsIPrefLocalizedString,
          pls
        );
        break;
      }

      case "GeckoView:StorageDelegate:Attached":
        InitLater(() => {
          const loginDetection = Cc[
            "@mozilla.org/login-detection-service;1"
          ].getService(Ci.nsILoginDetectionService);
          loginDetection.init();
        });
        break;

      case "GeckoView:CrashPullController.Delegate:Attached":
        if (!this.RemoteSettingsCrashPull) {
          GeckoViewUtils.addLazyGetter(this, "RemoteSettingsCrashPull", {
            module: "resource://gre/modules/RemoteSettingsCrashPull.sys.mjs",
          });
          GeckoViewUtils.addLazyGetter(this, "crashPullCallback", {
            module: "resource://gre/modules/ChildCrashHandler.sys.mjs",
          });
          InitLater(() =>
            this.RemoteSettingsCrashPull.start(this.crashPullCallback)
          );
        }
        break;
    }
  }
}

GeckoViewStartup.prototype.classID = Components.ID(
  "{8e993c34-fdd6-432c-967e-f995d888777f}"
);
GeckoViewStartup.prototype.QueryInterface = ChromeUtils.generateQI([
  "nsIObserver",
]);
