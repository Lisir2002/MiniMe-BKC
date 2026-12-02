import { ABS_MAX, ABS_X, ABS_Y, ANSI, ATT_MTU, AttachOptions, BTN_LEFT, BTN_MIDDLE, BTN_RIGHT, BT_RX_WINDOW, BT_TX_WINDOW, BaseDisk, BlockDevice, BlockStats, Bluetooth, BluetoothBus, BluetoothController, BluetoothDevice, BluetoothDeviceOptions, BluetoothDeviceStats, BluetoothHost, BluetoothOption, BluetoothSink, BluetoothSnapshot, BluetoothState, BluetoothStats, BootError, BootFailStage, BootProgress, BootStage, ByteDuplex, ByteStream, BytesSource, CAMERA_CODECS, CAMERA_FOURCC_H264, CAMERA_FOURCC_I420, CAMERA_FOURCC_NV12, CAMERA_FOURCC_YUYV, CAMERA_MAX_FRAME_BYTES, CAPTURE_MAX_S, CAPTURE_TARGET_S, CHUNK_CLOCK, CHUNK_QUEUE_BYTES, CHUNK_QUEUE_MAX, CMD_PORT, CameraChunkQueue, CameraChunkSink, CameraCodec, CameraFormat, CameraFrameStore, CameraFramesReader, CameraFramesWriter, CameraHost, CameraHostOptions, CameraOption, CameraPixelFormat, CameraSnapshot, CameraSource, CameraStats, CameraStoreStats, CameraStoredFrame, CameraStreamFormat, CameraVideoFrame, ChunkCounts, ChunkGate, ChunkRead, ChunkRingReader, ChunkRingWriter, CommandError, CommandErrorCode, CommandsOption, ConnectOptions, ConsoleRouter, ConsoleRouterOptions, ControlState, CowDisk, CowDiskOptions, CowDiskStats, CreateKernelOptions, DEFAULT_DISPLAY_SIZE, DEVICE_SPEC_VERSION, DOM_CODE_TO_LINUX, DataDiskSpec, Deframer, DeviceKind, DeviceSnapshots, DiskBase, DiskInUseError, DiskSnapshotState, DiskSpec, DiskState, DisplayFrame, DisplayHost, DisplayHostOptions, DisplayMode, DisplayOption, DisplaySize, DisplayStats, DistroDisk, DistroHeader, DistroIndex, DistroIndexEntry, DistroInfo, DistroSource, DownloadProgress, EV_ABS, EV_KEY, EV_REL, EV_SYN, Evdev, ExecOptions, ExecResult, ExitKind, ExitResult, FAKE_LOOPBACK_CHAR, FAKE_LOOPBACK_SERVICE, FOURCC_XRGB8888, FS_DEFAULT_OWNER, F_DISCARD, F_FLUSH, F_RO, F_WRITE_ZEROES, FakeCharacteristic, FakeDescriptor, FakeGattCall, FakeGattCentral, FakePeripheral, FakeSerialBackend, FakeSerialCall, FakeSerialOptions, FakeService, FakeUsbBackend, FakeUsbCall, FakeUsbOptions, FetchRoute, FetchRoutesBackend, FetchRoutesOptions, FileDiskSpec, FlushTracker, Fs, FsAttr, FsDirEntry, FsError, FsFile, FsFileType, FsOpenFlags, FsSetAttr, FsSource, FsStatFs, FsTree, FsTreeFile, GATT_PROP_BROADCAST, GATT_PROP_EXTENDED, GATT_PROP_INDICATE, GATT_PROP_NOTIFY, GATT_PROP_READ, GATT_PROP_SIGNED_WRITE, GATT_PROP_WRITE, GATT_PROP_WRITE_NO_RESPONSE, GL_FORWARDER, GL_PORT, GattCentral, GattCharacteristicInfo, GattConnection, GattDescriptorInfo, GattDeviceInfo, GattError, GattErrorKind, GattPath, GattServiceInfo, GlHost, GlOption, GlOptions, GlRendererStatus, GlStats, GuestConnect, GuestSocket, H264Pattern, H264PatternOptions, H264Profile, H264_PROFILES, H4Framer, H4StreamController, H4StreamControllerOptions, HOLD_CLOCK_LAG_MS, HTTP_MAX_HEADER_BYTES, HostCommand, HostCommandContext, HostCommandResult, HttpBase, HttpBaseOptions, HttpBaseStats, HttpDiskSpec, IMPORTANT, INPUT_KEYBOARD, INPUT_MOUSE, INPUT_TABLET, IRQ_BT, IRQ_SERIAL, IRQ_SYNC, IRQ_USB, InlineShmFile, InputHost, InputHostOptions, InputState, InputStats, InstanceStats, JitHost, JitHostOptions, JitStats, KSTAMP, KWSPARSE_MAGIC, Kernel, KernelConfig, KernelHandle, KernelInstance, KernelLineInfo, KernelSnapshot, KernelSource, KernelStats, KernelTransport, KwemuStats, KwsparseImage, LoadOptions, MUX, MaybePromise, MemoryFs, MemoryFsChange, MemoryStage, Mount, MountError, MountErrorCode, MountOptions, MountSpec, MountStats, MountsOption, NetBackend, NetBackendSpec, NetConnection, NetConnectionEvents, NetDevice, NetSpec, NetStack, NetStackOptions, NetStats, NetTunnel, NetTunnelConfig, NetTunnelResolver, NetTunnelStats, OPFS_EXTENT, OpfsDisk, OpfsDiskDir, OpfsDiskOptions, OpfsDiskStats, OpfsFormat, OpfsHeader, OpfsSyncFile, OverlayStore, PROFILE_ANON, PROFILE_UNKNOWN, PatternSourceOptions, PipeOptions, PlaneLayout, ProfileCpu, ProfileFile, ProfileFileReader, ProfileOptions, ProfilePage, ProfileProcPage, ProfileReport, ProfileRow, ProfileSite, ProfileSymbol, ProfileTier, Pty, PtyEnd, PtyError, PtyErrorCode, PtyOptions, PtySize, REL_WHEEL, REL_X, REL_Y, RemoteTunnel, SCAN_REPEAT_MS, SERIAL_MAX_PORTS, SHM_PAGE_SIZE, SNAPSHOT_COMMIT_TIMEOUT_MS, SOUND_FORMAT_S16_LE, SOUND_FORMAT_U8, SamplerHandle, SamplerInit, Serial, SerialBackend, SerialBackendInfo, SerialConfig, SerialDevice, SerialDeviceOptions, SerialDeviceStats, SerialHost, SerialInputSignals, SerialOption, SerialOutputSignals, SerialPhase, SerialPortState, SerialSnapshot, SerialStats, Shm, ShmBackend, ShmCall, ShmCallResult, ShmClient, ShmCloseReason, ShmDevice, ShmDeviceOptions, ShmDeviceStats, ShmError, ShmFile, ShmInPlace, ShmInfo, ShmLocal, ShmPlace, ShmShareServer, ShmStats, SkippedDisk, SnapshotCommitError, SnapshotHoldDecision, SnapshotOptions, SoundChunk, SoundEvent, SoundFormat, SoundHost, SoundHostOptions, SoundInOption, SoundInQueue, SoundInRingReader, SoundInRingWriter, SoundInStats, SoundOption, SoundRingReader, SoundRingRecord, SoundRingWriter, SoundSink, SoundSource, SoundState, SoundStats, SparseBase, SpawnOptions, StoreIndex, StreamHost, StreamHostStats, Subprocess, SupportReport, TTY_DETACH_TIMEOUT, TTY_FEATURE_CONNECT, TTY_FEATURE_DETACH, TTY_FEATURE_PIPES, TTY_FEATURE_USER, TTY_PORT, TTY_SIGNALS, TTY_VERSION, TUNNEL_MTU, TailscaleClient, TailscaleClientOptions, TailscaleEvent, TailscaleExitNodeStatus, TailscaleExitStatus, TailscalePeerStatus, TailscaleRegionStatus, TailscaleSpec, TailscaleState, TailscaleStats, TailscaleStatus, TtyFrame, TtyFrameParser, TtySessionSnapshot, USB_DEFAULT_PORTS, USB_MAX_PORTS, USB_PROTECTED_CLASSES, Usb, UsbAttachOptions, UsbBackend, UsbBackendInfo, UsbConfigInfo, UsbControlSetup, UsbDevice, UsbDeviceKey, UsbDeviceStats, UsbEndpointInfo, UsbHost, UsbInResult, UsbIsoInResult, UsbIsoOutResult, UsbOption, UsbOutResult, UsbPhase, UsbPortState, UsbSnapshot, UsbSpeed, UsbStats, UsbTransferStatus, VA_PORT, VK_PORT, VSOCK_GUEST_CID, VSOCK_HEADER_SIZE, VSOCK_HOST_CID, VaContextStats, VaHost, VaOption, VaOptions, VaStats, VaStatus, VirglTotals, VirtualLeActivity, VirtualLeController, VirtualLeOptions, VirtualLeStats, VkExternalRef, VkGpuAdapter, VkGpuDevice, VkHost, VkOption, VkOptions, VkRendererStatus, VkStats, Vsock, VsockConnection, VsockDevice, VsockDeviceOptions, VsockDeviceStats, VsockError, VsockHeader, VsockHost, VsockHostOptions, VsockListener, VsockOption, VsockStats, VtestRenderer, WASI_EXEC_PORT, WasiExecOptions, WasiExecServer, WasiExecStats, WispBackend, WispBackendOptions, WorkerKernel, WorkerKernelOptions, WorkerOption, ZERO_BLOCK, ZeroBase, advertisingData, attachPty, avccToAnnexB, blackFrame, bundledBoot, cameraCompressed, cameraFourcc, cameraFrameBytes, cameraInitBits, cameraPixelFormat, canonicalUuid, checkJspi, checkSupport, connectGuest, convertPcm, createCameraFrames, createChunkRing, createSoundInRing, createSoundRing, createTailscaleClient, decodeKwsparse, decodeSerialConfig, decodeSnapshot, decodeVsockHeader, deriveSpeed, deviceAddress, domButtonToLinux, domCodeToLinux, download, encodeKwsparse, encodeSerialConfig, encodeSnapshot, encodeTtyAttach, encodeTtyFrame, encodeTtyOpen, encodeTtyResize, encodeVsockPacket, execSubprocess, fakeDemoPeripheral, fetchOver, fetchRoutes, filterConfig, floatToPcm, formatAddress, formatProfile, frame, frameToPpm, gunzipIfNeeded, gzipBlob, h264Codec, h264Level, h4Length, inlineShm, ip4, ip4str, isDiskSpec, isNetSpec, isZeroBlock, jitSimd, kwsparseHeader, loadBytes, loadKernelModule, loadTailscale, moduleIsMemory64, nalTypes, nalUnits, parameterSets, parseAddress, parseConfig, patternSource, pcmToFloat32, probeDistro, randomControllerAddress, readDistroHeader, readKwsparse, rgbaToI420, rgbaToNv12, rgbaToYuyv, sharedMemoryAvailable, shortUuid, snapshotCpuMismatch, snapshotDeviceMismatch, snapshotDiskMismatch, spawnPty, spawnSubprocess, symbolizeProfile, testPattern, wavHeader, wispBackend, withParameterSets, xrgbToRgba, yuv420To } from "./_chunks/index.mjs";
interface IdbStoreOptions {
  log?: ((msg: string) => void) | null;
  durability?: IDBTransactionDurability;
}
/** Overlay persistence in IndexedDB: database "kwdisk:<name>". */
export declare class IdbStore implements OverlayStore {
  #private;
  readonly name: string;
  log: (msg: string) => void;
  durability: IDBTransactionDurability;
  dbp: Promise<IDBDatabase> | null;
  constructor(name: string, { log, durability }?: IdbStoreOptions);
  /**
   * Read the index: the numbers of all stored blocks (not their data).
   * If the database belongs to another identity: onMismatch "clear" drops
   * the blocks (logged loudly), "refuse" leaves everything alone and
   * returns {mismatch: storedIdentity}. With write: false nothing is
   * written (a read-only transaction; a fresh database stays unmarked).
   */
  open(identity: string, { onMismatch, write }?: {
    onMismatch?: "clear" | "refuse";
    write?: boolean;
  }): Promise<StoreIndex>;
  /** Records for the given block numbers: Map block -> Uint8Array (missing blocks are absent). */
  getBlocks(blocks: number[]): Promise<Map<number, Uint8Array>>;
  /** One transaction: put [block, data] pairs, delete block numbers, and record the write generation if given. */
  save(puts: Array<[number, Uint8Array]>, dels?: number[], meta?: {
    gen: number;
  }): Promise<void>;
  /** One transaction: replace everything with these blocks and mark the store initialized (a new uid, generation 0). Returns the uid. */
  seed(entries: Iterable<[number, Uint8Array]>, identity: string): Promise<string>;
  /** All records, read in one transaction (a consistent snapshot). */
  readAll(): Promise<Map<number, Uint8Array>>;
  count(): Promise<number>;
  /**
   * Forget everything. Deleting a large disk's blocks takes a while, and a
   * page that reloads meanwhile aborts the transaction, so a marker is
   * committed first (a small transaction): open() treats a marked store
   * as empty and finishes the deletion.
   */
  clear(): Promise<void>;
  /** The stored identity, without reading the index (undefined: none, or a reset that was cut off). */
  identity(): Promise<string | undefined>;
  /** The meta record, read-only (nothing created but the empty database). */
  meta(): Promise<{
    identity?: string;
    initialized: boolean;
    uid?: string;
    gen: number;
    reset: boolean;
    fenced?: string;
  }>;
  /**
   * Up to `count` records from block `from` on, in block order (one
   * read-only transaction): [block, data] pairs, or with keysOnly the block
   * numbers alone (data is then empty). For reading a large store in
   * batches.
   */
  range(from: number, count: number, { keysOnly }?: {
    keysOnly?: boolean;
  }): Promise<Array<[number, Uint8Array]>>;
  /** Replace the identity `from` with `to`, with `extra` meta records (one transaction; false if the stored identity is not `from`). The blocks stay. */
  relabel(from: string, to: string, extra?: Record<string, unknown>): Promise<boolean>;
  /** Put meta records (one transaction; undefined deletes the key). */
  putMeta(entries: Record<string, unknown>): Promise<void>;
  /**
   * Delete up to `count` blocks, the lowest first (one transaction, whose
   * key range is exactly those blocks), only while the stored identity
   * passes `guard` (checked in the same transaction; nothing is deleted
   * otherwise, and this resolves -1). The meta stays. Resolves the number
   * deleted (0: none left).
   */
  removeBlocks(count: number, guard: (identity: string | undefined) => boolean): Promise<number>;
  close(): Promise<void>;
}
interface HttpDiskOptions {
  /** Name of the saved overlay (default: the URL). */
  name?: string;
  /** Save the overlay in IndexedDB on each flush (default true, if IndexedDB exists). */
  persist?: boolean;
  chunkSize?: number;
  log?: (msg: string) => void;
  /** A save failed (e.g. QuotaExceededError). */
  onError?: (err: unknown) => void;
}
/**
 * A disk image served over HTTP, read lazily with Range requests, written to
 * a copy-on-write overlay, optionally persisted in IndexedDB under `name`.
 * A saved overlay that belongs to another version of the image (size, ETag)
 * is dropped, loudly (it would corrupt the file system).
 */
export declare function openHttpDisk(url: string, { name, persist, chunkSize, log, onError }?: HttpDiskOptions): Promise<CowDisk>;
/** Drop the persisted overlay of a disk opened with openHttpDisk(…, {name}). */
export declare function resetHttpDisk(name: string): Promise<void>;
/**
 * A distro image served over HTTP (relative to the page) as the read-only
 * disk createKernel({ distro }) takes: read lazily with Range requests,
 * after the prefetch its distro header asks for (`prefetch` overrides it,
 * false turns it off; HttpBaseOptions.prefetch), which starts here;
 * nothing kept in IndexedDB, every range checked against the image first
 * seen (HttpBase strict). For a caller that needs the disk before
 * booting (snapshotDiskMismatch(); the distro is the snapshot's first disk);
 * createKernel({ distro: url }) opens it the same way. The disk's `stats`
 * say what was fetched.
 */
export declare function openDistroDisk(url: string, { chunkSize, prefetch, log }?: {
  chunkSize?: number;
  prefetch?: number | false;
  log?: (msg: string) => void;
}): Promise<DistroDisk>;
export declare const DATA_DISK_NAME = "kwdata";
export declare const DATA_DISK_VERSION = "v1";
/** Where a data disk is kept: "idb" (IndexedDB, the default) or "opfs" (OPFS extent files, in a dedicated worker only). */
type DataDiskBackend = "idb" | "opfs";
interface DataDiskNameOptions {
  /** Default "kwdata". */
  name?: string;
  /** Format version, default DATA_DISK_VERSION. */
  version?: string;
  log?: (msg: string) => void;
  /** Default "idb". */
  backend?: DataDiskBackend;
  /** OPFS: this directory instead of OPFS's kwdisk/<name>-<version> (another file system, a test's in-memory one; no worker needed then). */
  dir?: OpfsDiskDir;
}
/** The store of a data disk: database "kwdisk:<name>-<version>" and its identity. */
export declare function dataDiskStore(size: number, { name, version, log }?: DataDiskNameOptions): {
  store: IdbStore;
  identity: string;
};
/** Appended to the IndexedDB identity of a data disk moved to OPFS or set aside for a new one (its blocks go with clearMovedDataDisk(); the meta stays). */
export declare const DATA_DISK_FENCE = " moved=opfs";
interface OpenDataDiskOptions extends DataDiskNameOptions {
  /** The template: a kwsparse image (gzipped or not), or a decoded one. */
  template: Uint8Array | ArrayBuffer | KwsparseImage;
  /**
   * "persistent" (default): the IndexedDB store, seeded from the template
   * on first use. "snapshot": memory only, starting from a consistent copy
   * of the saved disk if it is at most snapshotLimit bytes, else from the
   * template (e.g. another tab owns the disk). The OPFS backend has no
   * snapshot mode.
   */
  mode?: "persistent" | "snapshot";
  /** Default 64 MiB; below 0 the saved disk is not read at all (the template). */
  snapshotLimit?: number;
  /**
   * The disk's size in bytes (rounded down to 4 KiB, at least the
   * template's): a new disk is made this large, a saved disk smaller than
   * this grows to it, a larger one keeps its size (a disk never shrinks).
   * The guest's /init grows the file system to the device. Default: the
   * saved disk's size, or the template's for a new one. Snapshot mode never
   * grows a saved disk.
   */
  size?: number;
  onError?: (err: unknown) => void;
  /** OPFS: how long to wait for a disk another worker still holds (a closing one), in ms (default 5000; then DiskInUseError). */
  waitMs?: number;
}
/**
 * Open the data disk. The result has .persistent, and .notice when it is
 * not the persistent disk. Throws a DataDiskFormatError if the saved disk
 * has another identity (format), or was moved to OPFS (an IndexedDB copy
 * fenced by migrateDataDisk()); nothing is cleared, the caller decides (the
 * page runs a snapshot of the template and says why).
 *
 * With backend "opfs" the disk is an OpfsDisk, which runs only in a
 * dedicated worker: elsewhere, or where OPFS is refused (no secure context,
 * a private window), this rejects with an OpfsUnavailableError; while
 * another tab or worker has the disk open, with a DiskInUseError. A disk
 * whose making was cut off is made again from the template.
 */
export declare function openDataDisk(o: OpenDataDiskOptions & {
  backend: "opfs";
}): Promise<OpfsDisk>;
export declare function openDataDisk(o: OpenDataDiskOptions & {
  backend?: "idb";
}): Promise<CowDisk>;
export declare function openDataDisk(o: OpenDataDiskOptions): Promise<CowDisk | OpfsDisk>;
/**
 * Replace the persisted data disk with a kwsparse image (gzipped or not).
 * The disk must not be attached (or be detached, followed by a reload).
 * With backend "opfs" this runs only in a dedicated worker (OpenDataDiskOptions).
 */
export declare function importDataDisk(bytes: Uint8Array | ArrayBuffer, { name, version, size, log, backend, waitMs, dir }?: DataDiskNameOptions & {
  size?: number;
  waitMs?: number;
}): Promise<{
  size: number;
  blocks: number;
}>;
/**
 * Forget the persisted data disk; the next boot starts again from the
 * template. With backend "opfs" this removes its directory (anywhere OPFS
 * works; a DiskInUseError while a worker has it open).
 */
export declare function resetDataDisk({ name, version, backend }?: DataDiskNameOptions): Promise<void>;
/** What is saved of a data disk in one backend (dataDiskInfo()). */
interface DataDiskInfo {
  backend: DataDiskBackend;
  /** Something is saved (a disk, maybe incomplete). */
  exists: boolean;
  /** It is usable: seeded (IndexedDB), or a finished format (OPFS). */
  complete: boolean;
  /** Its identity (IndexedDB: as stored, fenced or not). */
  identity?: string;
  /** The size in its identity, if it is a data disk of this name and format. */
  size?: number;
  uid?: string;
  gen?: number;
  /** IndexedDB: moved to OPFS (the identity is fenced; its blocks are removed after the move, the meta kept as a tombstone). */
  fenced?: boolean;
  /**
   * IndexedDB, fenced: why. "fresh": set aside for a new disk; "migrating":
   * fenced by a copy to OPFS that had not confirmed its end (it did when
   * the OPFS disk is complete with this uid); "migrated": the copy ended.
   * Absent: unknown (treat as "migrating").
   */
  fencedFor?: "fresh" | "migrating" | "migrated";
  /** IndexedDB: stored blocks; OPFS: extent files. */
  blocks?: number;
  files?: number;
  /** The bytes it keeps in the browser's storage: IndexedDB blocks × 4096; OPFS (asked for with `bytes`) the extent files' lengths. */
  bytes?: number;
  /** OPFS: how it was made ("template", "imported", "migrated"). */
  origin?: string;
  /** OPFS: another worker holds it, so its header could not be read. */
  inUse?: boolean;
}
/**
 * What a backend holds of the data disk, read without opening it for use
 * (anywhere: no worker needed, nothing written; for IndexedDB nothing is
 * created where indexedDB.databases() says the database is missing).
 */
export declare function dataDiskInfo({ name, version, backend, bytes }?: DataDiskNameOptions & {
  /** OPFS: also sum the extent files' lengths (one lookup per file). */
  bytes?: boolean;
}): Promise<DataDiskInfo>;
/**
 * Fence the IndexedDB data disk, set aside for a new OPFS disk (meta
 * `fenced`: "fresh"; migrateDataDisk() fences its own copy): true if it was
 * fenced now. The blocks stay until clearMovedDataDisk().
 * Nothing in the SDK takes a fence off again (only a migration whose last
 * step failed, for the disk it fenced itself).
 */
export declare function fenceDataDisk({ name, version, log }?: DataDiskNameOptions): Promise<boolean>;
interface ClearMovedDataDiskOptions extends DataDiskNameOptions {
  /** Blocks per transaction (default 1024). */
  batch?: number;
  /** Pause between transactions, in ms (default 20), so that the removal stays in the background. */
  pauseMs?: number;
  /** After each transaction: blocks removed so far by this call. */
  onProgress?: (removed: number) => void;
  signal?: AbortSignal;
}
/**
 * Remove the blocks of a fenced IndexedDB data disk (one moved to OPFS, or
 * set aside for a new one), in batches of one transaction each, so that a
 * page that ends meanwhile keeps what was done and a later call goes on.
 * The meta stays, with the fenced identity: a tombstone that openDataDisk()
 * (and an older SDK) refuses with a DataDiskFormatError, instead of seeding a
 * new disk in IndexedDB. Every transaction checks the fence first, so the
 * blocks of an unfenced disk are never removed: it rejects then. Resolves the
 * number of blocks removed.
 */
export declare function clearMovedDataDisk({ name, version, log, batch, pauseMs, onProgress, signal }?: ClearMovedDataDiskOptions): Promise<number>;
/** The copy would not fit in the browser's storage quota (migrateDataDisk()). */
export declare class DataDiskSpaceError extends Error {
  name: string;
  /** Bytes the copy needs, and bytes free (quota - usage), as navigator.storage.estimate() tells. */
  need: number;
  free: number;
  constructor(need: number, free: number);
}
interface MigrateDataDiskOptions extends DataDiskNameOptions {
  /** Progress: IndexedDB records copied of `total`. */
  onProgress?: (p: {
    done: number;
    total: number;
  }) => void;
  /** Refuse with a DataDiskSpaceError a copy that does not fit in the quota (navigator.storage.estimate()); default true. */
  checkSpace?: boolean;
  /** Records per IndexedDB read (default 1024: 4 MiB). */
  batch?: number;
  waitMs?: number;
}
/**
 * Copy the IndexedDB data disk to OPFS, one way (in a dedicated worker; the
 * disk attached in neither place, the caller holding the one-tab lock),
 * replacing the OPFS disk. The records are read in batches by key range,
 * never all at once, after a check that the copy fits beside the IndexedDB
 * disk (both exist until clearMovedDataDisk()). The copy keeps the uid and
 * write generation, so a machine snapshot made on the IndexedDB disk resumes
 * on the OPFS one. Then the IndexedDB disk is fenced (its identity
 * relabelled, the blocks kept), and only then is the OPFS disk's header
 * made complete; if that last step fails, the fence comes off again, so
 * the IndexedDB disk stays usable, and the OPFS disk is not complete (its
 * next opener makes it again). A fenced disk (moved already) is refused:
 * the move is one way. After it resolves, clearMovedDataDisk() may remove
 * the IndexedDB blocks.
 */
export declare function migrateDataDisk({ name, version, log, onProgress, checkSpace, batch, waitMs, dir }?: MigrateDataDiskOptions): Promise<{
  identity: string;
  blocks: number;
  bytes: number;
  uid: string;
  gen: number;
  kept: boolean;
}>;
/** OPFS cannot be used here: no navigator.storage.getDirectory(), not a secure context, the browser refused it, or (for an OpfsDisk) not a dedicated worker. */
export declare class OpfsUnavailableError extends Error {
  name: string;
}
/** Why OPFS is not available here for reading and removing disks (null: try navigator.storage.getDirectory()). */
export declare function opfsBlocker(): string | null;
/** Why an OpfsDisk cannot run here (it needs a dedicated worker's synchronous file handles), or null. */
export declare function opfsDiskBlocker(): string | null;
/** Resolves true where navigator.storage.getDirectory() answers (a private window may refuse it). */
export declare function opfsAvailable(): Promise<boolean>;
/**
 * Sizes createKernel() tries, in order, when the requested memory cannot be
 * allocated (phones often lack the address space for the larger ones).
 */
export declare const DEFAULT_MEMORY_FALLBACK_MIB: readonly number[];
/** A phone or tablet: a coarse pointer (touch) or a mobile user agent (the old page's rule). */
export declare function isMobile(): boolean;
/**
 * A memory size for this device: from navigator.deviceMemory (secure
 * contexts only) when known, else 512 MiB on phones and 2 GiB otherwise
 * (at most 512 MiB on a phone whatever it reports). Memory the guest never
 * touches costs the host nothing.
 */
export declare function autoMemoryMiB(opts?: {
  mobile?: boolean;
}): {
  mib: number;
  why: string;
};
/**
 * What an AudioOut does:
 * - "idle": nothing to hear so far, or nothing plays while the browser has
 *   the output suspended;
 * - "waiting": the guest plays, or played something that is held, and it
 *   starts at the user's next click, tap or key press on the page;
 * - "running": the output is on, and the guest has played something;
 * - "unavailable": this browser gives no Web Audio;
 * - "closed": after close().
 */
type AudioOutState = "idle" | "waiting" | "running" | "unavailable" | "closed";
interface AudioOutOptions {
  log?: (msg: string) => void;
  /**
   * How much of what the guest plays before the output first runs is kept,
   * in seconds (the latest; default 10, 0 for none).
   */
  holdSeconds?: number;
  /** Start muted. Default false. */
  muted?: boolean;
  /** `state` changed (called from a microtask; not for the first state, "idle"). */
  onChange?: (state: AudioOutState) => void;
  /** `playing` changed (called from a microtask). */
  onPlaying?: (playing: boolean) => void;
}
interface AudioOutStats {
  /** "worklet", "buffers" (the fallback), or null before there is an AudioContext. */
  mode: "worklet" | "buffers" | null;
  /** The AudioContext's state, or null before there is one. */
  state: string | null;
  sampleRate: number;
  /** Chunks dropped because too much was held or queued. */
  dropped: number;
  /** Times the output ran dry while a stream played. */
  underruns: number;
  /** Seconds queued in the output, as last reported. */
  queuedS: number;
  /** Seconds held until the output runs. */
  heldS: number;
}
/**
 * The sink of one kernel at a time. Nothing closes it when the kernel ends:
 * pass it to the next one, or close() it.
 */
interface AudioOut extends SoundSink {
  readonly state: AudioOutState;
  /**
   * The guest plays sound now: its stream runs and has had more than
   * silence within the last QUIET_S (0.5 s; a sound server's zeros do not
   * count), whether muted, held until a gesture, or heard.
   */
  readonly playing: boolean;
  /** Silences the output; the guest's stream goes on. */
  muted: boolean;
  /**
   * Start or resume the output: call it from a click or key handler (a
   * play button). Not needed for gestures that reach the document, which
   * start it by themselves while something plays. Without a gesture so far
   * it does nothing but wait for one.
   */
  resume(): void;
  stats(): AudioOutStats;
  /** Stop for good: releases the AudioContext, the listeners and what is held. */
  close(): Promise<void>;
}
/** A SoundSink that plays the guest's PCM through Web Audio (see the top of this file). */
export declare function createAudioOut(opts?: AudioOutOptions): AudioOut;
/**
 * What an AudioIn does:
 * - "idle": no program records, or the microphone was released;
 * - "asking": waiting for the user to allow the microphone;
 * - "waiting": allowed, and the microphone starts at the next tap, click or key press;
 * - "running": the guest records the microphone;
 * - "denied": the user or a policy refused (the guest records silence; asked again at the next open);
 * - "unavailable": no microphone, no media devices here, or no AudioWorklet;
 * - "closed": after close().
 */
type AudioInState = "idle" | "asking" | "waiting" | "running" | "denied" | "unavailable" | "closed";
interface AudioInOptions {
  log?: (msg: string) => void;
  /** The audio track's constraints (default: one channel; the browser's echo cancellation, noise suppression and gain control). */
  constraints?: MediaTrackConstraints;
  /** `state` changed (called from a microtask). */
  onChange?: (state: AudioInState) => void;
}
interface AudioInStats {
  /** "ring" (the worklet writes the capture ring), "messages", or null before the first capture. */
  mode: "ring" | "messages" | null;
  /** The AudioContext's rate, or 0 before there is one. */
  sampleRate: number;
  /** The rate the guest records at, or 0. */
  rate: number;
  /** Without the ring: samples queued for read(). */
  queued: number;
  /** The microphone's name as the browser gives it (its track's label), or "" while there is none. */
  device: string;
}
/** A capture source for one kernel at a time; pass it to the next one, or close() it. */
interface AudioIn extends SoundSource {
  readonly state: AudioInState;
  stats(): AudioInStats;
  /**
   * Ask for the microphone again now, while a program has the device open
   * and it was refused or unavailable ("denied", "unavailable"): call it
   * from a click (a browser may only ask again then). Otherwise nothing.
   */
  retry(): void;
  /** Stop for good: releases the microphone and the AudioContext. */
  close(): Promise<void>;
}
/** A SoundSource that records the user's microphone (see the top of this file). */
export declare function createAudioIn(opts?: AudioInOptions): AudioIn;
/** The part of a VideoFrame used here. */
interface EncFrame {
  readonly displayWidth: number;
  readonly displayHeight: number;
  readonly timestamp?: number;
  readonly colorSpace?: {
    primaries?: string | null;
    transfer?: string | null;
    matrix?: string | null;
    fullRange?: boolean | null;
  } | null;
  close(): void;
}
/** The part of an EncodedVideoChunk used here. */
interface EncChunk {
  readonly type: string;
  readonly byteLength: number;
  readonly timestamp: number;
  copyTo(dest: Uint8Array): void;
}
interface EncVideoEncoder {
  readonly state: string;
  readonly encodeQueueSize: number;
  configure(config: object): void;
  encode(frame: EncFrame, opts?: {
    keyFrame?: boolean;
  }): void;
  close(): void;
}
/** VideoEncoder and VideoFrame (globalThis's, or stand-ins). */
interface EncWebCodecs {
  VideoEncoder: {
    new (init: {
      output: (chunk: EncChunk, meta?: {
        decoderConfig?: {
          description?: BufferSource;
        };
      }) => void;
      error: (e: Error) => void;
    }): EncVideoEncoder;
    isConfigSupported(config: object): Promise<{
      supported?: boolean;
    }>;
  };
  VideoFrame: new (source: any, init?: any) => EncFrame;
}
/** A VideoFrame's colour space (VideoColorSpaceInit's fields). */
interface CameraColour {
  primaries: string | null;
  transfer: string | null;
  matrix: string | null;
  fullRange: boolean | null;
}
/** What a CameraEncoder did. */
interface CameraEncoderStats {
  /** frames encoded, of them black, of them the camera's last frame again (it was late), frames dropped (not due, or the encoder busy), chunks out, key frames out, bytes out */
  frames: number;
  black: number;
  repeated: number;
  skipped: number;
  chunks: number;
  keyFrames: number;
  bytes: number;
  /** chunks the guest's side dropped (it asked for a key frame then) */
  dropped: number;
  /** encoder errors, reclamations, encoders made, configurations moved past, key frames given SPS and PPS */
  errors: number;
  reclaims: number;
  encoders: number;
  fallbacks: number;
  setsAdded: number;
  /** the configuration in use, or null */
  codec: string | null;
  hardwareAcceleration: string | null;
  /** the colour space black frames get (the camera's once seen) */
  colorSpace: CameraColour;
}
/**
 * What a Camera does:
 * - "idle": no program streams, or the camera was released;
 * - "asking": waiting for the user to allow the camera;
 * - "running": the guest gets the camera's frames;
 * - "denied": the user or a policy refused (black frames; asked again at the next start);
 * - "unavailable": no camera, no media devices here, or the track ended;
 * - "closed": after close().
 */
type CameraState = "idle" | "asking" | "running" | "denied" | "unavailable" | "closed";
interface CameraOptions {
  log?: (msg: string) => void;
  /** Constraints added to the video track's (default: the stream's size and rate as ideal values). */
  constraints?: MediaTrackConstraints;
  /** `state` changed (called from a microtask). */
  onChange?: (state: CameraState) => void;
  /** Offer H.264 where the browser's encoder makes it (camera-encoder.ts). Default true. */
  h264?: boolean;
  /** The camera's colour space as an earlier session saw it (onColorSpace): what H.264 black frames are tagged with until a frame says. */
  colorSpace?: CameraColour | null;
  /** The camera's frames named another colour space than known so far. */
  onColorSpace?: (c: CameraColour) => void;
  /** @internal WebCodecs' VideoEncoder and VideoFrame (default globalThis's): stand-ins in tests. */
  webCodecs?: EncWebCodecs;
}
interface CameraInStats {
  /** "processor" (MediaStreamTrackProcessor), "video" (a <video> element), or null before the first stream. */
  mode: "processor" | "video" | null;
  /** What the track gives (0 before it runs). */
  trackWidth: number;
  trackHeight: number;
  /** Frames converted for the guest, and of those, drawn through a canvas (scaled or RGB). */
  converted: number;
  scaled: number;
  /** Whether H.264 is offered (the probe took every size), and the running or last H.264 stream's encoder. */
  h264: boolean;
  /** The camera's frames' colour space as last seen (or the option's), null before. */
  colorSpace: CameraColour | null;
  encoder?: CameraEncoderStats;
  /** The camera's name as the browser gives it (its track's label), or "" while there is none. */
  device: string;
}
/** A camera source for one kernel at a time; pass it to the next one, or close() it. */
interface Camera extends CameraSource {
  readonly state: CameraState;
  stats(): CameraInStats;
  /**
   * Ask for the camera again now, while the guest streams and it was
   * refused or unavailable ("denied", "unavailable" without a track): call
   * it from a click (a browser may only ask again then). Otherwise nothing.
   */
  retry(): void;
  /** The newest VideoFrame (owned by the camera: clone() it to keep it), or null. */
  currentFrame(): VideoFrame | null;
  /** Stop for good: releases the camera. */
  close(): Promise<void>;
}
/** A CameraSource that gives the user's camera to the guest (see the top of this file). */
export declare function createCamera(opts?: CameraOptions): Camera;
type UserMediaResult = {
  stream: MediaStream;
} |
/** unavailable: no getUserMedia here (an insecure context) or no such device; denied: the user or a policy refused; failed: anything else. */
{
  error: "unavailable" | "denied" | "failed";
  message: string;
};
/**
 * Ask for `constraints`. `what` names the device in the messages (e.g.
 * "microphone"). Never rejects.
 */
export declare function requestUserMedia(constraints: MediaStreamConstraints, what: string): Promise<UserMediaResult>;
/** Stop every track of `stream` (null: nothing). */
export declare function stopUserMedia(stream: MediaStream | null | undefined): void;
/**
 * Why this thread cannot run CPU threads, or undefined if it can: shared
 * memory (a cross-origin isolated page), Web Workers here (nested ones in
 * a worker), Atomics.waitAsync (CPU 0's idle wait for another CPU's IPI)
 * and a thread that may block (not a browser's main thread). With
 * `worker: true`, for a kernel in a worker that this thread starts
 * (createKernel({ worker: true })): the page's view, without the
 * main-thread check; the worker checks again before it starts CPUs.
 */
export declare function webCpuBlocker(opts?: {
  worker?: boolean;
}): string | undefined;
/** Run the guest's WASI programs (kwwasi, vsock port 1021) on this host, each in a Web Worker. */
export declare function serveWasiPrograms(vsock: Vsock, opts?: WasiExecOptions): WasiExecServer;
/** The parts of Web Serial's SerialPort this uses (TypeScript's DOM library has no Web Serial). */
interface WebSerialPort extends EventTarget {
  readonly readable: ReadableStream<Uint8Array> | null;
  readonly writable: WritableStream<Uint8Array> | null;
  readonly connected?: boolean;
  open(options: {
    baudRate: number;
    dataBits?: number;
    stopBits?: number;
    parity?: string;
    bufferSize?: number;
    flowControl?: string;
  }): Promise<void>;
  close(): Promise<void>;
  getInfo(): {
    usbVendorId?: number;
    usbProductId?: number;
    bluetoothServiceClassId?: number | string;
  };
  setSignals(signals: {
    dataTerminalReady?: boolean;
    requestToSend?: boolean;
    break?: boolean;
  }): Promise<void>;
  getSignals(): Promise<SerialInputSignals>;
  forget?(): Promise<void>;
}
/** navigator.serial. */
interface WebSerial extends EventTarget {
  requestPort(options?: {
    filters?: Array<{
      usbVendorId?: number;
      usbProductId?: number;
    }>;
  }): Promise<WebSerialPort>;
  getPorts(): Promise<WebSerialPort[]>;
}
/** navigator.serial where there is one. */
export declare function webSerial(): WebSerial | undefined;
/**
 * Why Web Serial cannot be used here, or undefined: no navigator.serial
 * (browsers other than Chromium-based desktop ones), not a secure context
 * (https or localhost), or a permissions policy that blocks `serial`.
 */
export declare function webSerialBlocker(): string | undefined;
/** "USB 303a:1001" from getInfo(), or a Bluetooth service, or "serial port". */
export declare function serialPortLabel(info: {
  usbVendorId?: number;
  usbProductId?: number;
  bluetoothServiceClassId?: number | string;
}): string;
interface WebSerialBackendOptions {
  /** Web Serial's read and write buffer (default 16384 bytes; Web Serial's own is 255). */
  bufferSize?: number;
  log?: (msg: string) => void;
}
/** A Web Serial SerialPort as a SerialBackend: attach it with vm.serial.attach(). */
export declare class WebSerialBackend implements SerialBackend {
  #private;
  readonly port: WebSerialPort;
  readonly info: SerialBackendInfo;
  constructor(port: WebSerialPort, opts?: WebSerialBackendOptions);
  open(c: SerialConfig): Promise<void>;
  read(): Promise<Uint8Array | null>;
  write(data: Uint8Array): Promise<void>;
  setSignals(s: SerialOutputSignals): Promise<void>;
  getSignals(): Promise<SerialInputSignals>;
  close(): Promise<void>;
  listen(lost: () => void): () => void;
}
/** A Web Serial SerialPort as a SerialBackend (see WebSerialBackend). */
export declare function webSerialBackend(port: WebSerialPort, opts?: WebSerialBackendOptions): WebSerialBackend;
/** BluetoothCharacteristicProperties. */
interface WebBluetoothProperties {
  readonly broadcast: boolean;
  readonly read: boolean;
  readonly writeWithoutResponse: boolean;
  readonly write: boolean;
  readonly notify: boolean;
  readonly indicate: boolean;
  readonly authenticatedSignedWrites: boolean;
  readonly reliableWrite: boolean;
  readonly writableAuxiliaries: boolean;
}
/** BluetoothRemoteGATTDescriptor. */
interface WebBluetoothDescriptor {
  readonly uuid: string;
  readValue(): Promise<DataView>;
  writeValue(value: BufferSource): Promise<void>;
}
/** BluetoothRemoteGATTCharacteristic. */
interface WebBluetoothCharacteristic extends EventTarget {
  readonly uuid: string;
  readonly properties: WebBluetoothProperties;
  readonly value?: DataView | null;
  getDescriptors(): Promise<WebBluetoothDescriptor[]>;
  readValue(): Promise<DataView>;
  writeValue?(value: BufferSource): Promise<void>;
  writeValueWithResponse?(value: BufferSource): Promise<void>;
  writeValueWithoutResponse?(value: BufferSource): Promise<void>;
  startNotifications(): Promise<WebBluetoothCharacteristic>;
  stopNotifications(): Promise<WebBluetoothCharacteristic>;
}
/** BluetoothRemoteGATTService. */
interface WebBluetoothService {
  readonly uuid: string;
  readonly isPrimary: boolean;
  getCharacteristics(): Promise<WebBluetoothCharacteristic[]>;
  getIncludedServices?(): Promise<WebBluetoothService[]>;
}
/** BluetoothRemoteGATTServer. */
interface WebBluetoothServer {
  readonly connected: boolean;
  connect(): Promise<WebBluetoothServer>;
  disconnect(): void;
  getPrimaryServices(): Promise<WebBluetoothService[]>;
}
/** BluetoothDevice. */
interface WebBluetoothDevice extends EventTarget {
  readonly id: string;
  readonly name?: string | null;
  readonly gatt?: WebBluetoothServer | null;
  watchAdvertisements?(options?: {
    signal?: AbortSignal;
  }): Promise<void>;
  readonly watchingAdvertisements?: boolean;
  forget?(): Promise<void>;
}
/** navigator.bluetooth. */
interface WebBluetooth extends EventTarget {
  requestDevice(options: {
    acceptAllDevices?: boolean;
    filters?: unknown[];
    optionalServices?: Array<string | number>;
    optionalManufacturerData?: number[];
  }): Promise<WebBluetoothDevice>;
  getAvailability?(): Promise<boolean>;
  getDevices?(): Promise<WebBluetoothDevice[]>;
}
/** navigator.bluetooth where there is one. */
export declare function webBluetooth(): WebBluetooth | undefined;
/**
 * Why Web Bluetooth cannot be used here, or undefined: not a secure context
 * (https or localhost), no navigator.bluetooth (Firefox, Safari), or a
 * permissions policy that blocks `bluetooth`. Whether the computer has an
 * adapter is webBluetoothAvailable()'s (asynchronous).
 */
export declare function webBluetoothBlocker(): string | undefined;
/**
 * navigator.bluetooth.getAvailability(): false where the browser sees no
 * Bluetooth adapter (none, or one it cannot use); true where it does or
 * cannot say.
 */
export declare function webBluetoothAvailable(): Promise<boolean>;
/**
 * Chrome's blocklisted GATT services (WebBluetoothCG/registries,
 * gatt_blocklist.txt, as of 2026-06: HID, FIDO, firmware updaters that do
 * not check signatures). A page cannot reach them; requestDevice() drops
 * them from optionalServices.
 */
export declare const WEB_BLUETOOTH_BLOCKLIST: ReadonlySet<string>;
/**
 * The services requestDevice() asks for by default: every 16-bit UUID from
 * 0x1800 to 0x185f (the SIG's GATT services, assigned up to 0x185c as of
 * 2026-06; an unassigned one costs nothing), plus vendor services common
 * on hobby boards (Nordic UART, the HM-10 and similar modules' 0xffe0 and
 * 0xfff0), minus the blocklist.
 */
export declare const WEB_BLUETOOTH_SERVICES: ReadonlyArray<string>;
/**
 * A rejection of Web Bluetooth as a GattError. `op` picks the not-permitted
 * kind (Chrome's NotSupportedError "GATT operation not permitted." is a
 * read or a write the characteristic does not allow).
 */
export declare function gattErrorFromDom(e: unknown, op: "read" | "write" | "other"): GattError;
interface WebBluetoothCentralOptions {
  /** Services to ask for besides WEB_BLUETOOTH_SERVICES (16-bit numbers, "ffe0" or full UUIDs). */
  services?: Array<string | number>;
  label?: string;
  log?: (msg: string) => void;
}
/** Web Bluetooth as a GattCentral: the devices the user picked (requestDevice()) or allowed before. */
export declare class WebBluetoothCentral implements GattCentral {
  #private;
  readonly label: string;
  services: Array<string | number>;
  constructor(opts?: WebBluetoothCentralOptions);
  /** The devices allowed before (getDevices(), where the browser has it); resolves with how many there are. */
  init(): Promise<number>;
  /** The services requestDevice() asks for: the built-in ones, this.services and `extra`, as canonical UUIDs, the blocklisted ones left out. */
  optionalServices(extra?: Array<string | number>): string[];
  /**
   * The browser's chooser (call it from a user gesture: a click handler,
   * before anything is awaited). Resolves with the device picked, which
   * is added; rejects with NotFoundError when the chooser is closed.
   */
  requestDevice(opts?: {
    optionalServices?: Array<string | number>;
  }): Promise<GattDeviceInfo>;
  devices(): GattDeviceInfo[];
  /** The guest has a link to the device (a connection open). */
  connected(id: string): boolean;
  onDevice(listener: (d: GattDeviceInfo) => void): () => void;
  onRemove(listener: (id: string) => void): () => void;
  /** The guest scans: watch every known device's advertisements meanwhile (where the browser can). */
  scan(on: boolean): void;
  /** Forget a device (device.forget() where the browser has it: the page's permission goes) and drop it. */
  forget(id: string): Promise<void>;
  connect(id: string): Promise<GattConnection>;
}
/** The parts of WebUSB's USBDevice this uses (TypeScript's DOM library has no WebUSB). */
interface WebUsbDevice {
  readonly vendorId: number;
  readonly productId: number;
  readonly serialNumber?: string | null;
  readonly manufacturerName?: string | null;
  readonly productName?: string | null;
  readonly deviceVersionMajor?: number;
  readonly deviceVersionMinor?: number;
  readonly deviceVersionSubminor?: number;
  readonly opened: boolean;
  readonly configuration: {
    configurationValue: number;
  } | null;
  open(): Promise<void>;
  close(): Promise<void>;
  reset(): Promise<void>;
  selectConfiguration(value: number): Promise<void>;
  claimInterface(n: number): Promise<void>;
  releaseInterface(n: number): Promise<void>;
  selectAlternateInterface(n: number, alt: number): Promise<void>;
  clearHalt(direction: "in" | "out", endpoint: number): Promise<void>;
  controlTransferIn(setup: UsbControlSetup, length: number): Promise<{
    status: string;
    data?: DataView | null;
  }>;
  controlTransferOut(setup: UsbControlSetup, data?: BufferSource): Promise<{
    status: string;
    bytesWritten: number;
  }>;
  transferIn(endpoint: number, length: number): Promise<{
    status: string;
    data?: DataView | null;
  }>;
  transferOut(endpoint: number, data: BufferSource): Promise<{
    status: string;
    bytesWritten: number;
  }>;
  isochronousTransferIn(endpoint: number, packetLengths: number[]): Promise<{
    packets: Array<{
      status: string;
      data?: DataView | null;
    }>;
  }>;
  isochronousTransferOut(endpoint: number, data: BufferSource, packetLengths: number[]): Promise<{
    packets: Array<{
      status: string;
      bytesWritten: number;
    }>;
  }>;
}
/** navigator.usb. */
interface WebUsb extends EventTarget {
  requestDevice(options: {
    filters: Array<{
      vendorId?: number;
      productId?: number;
      classCode?: number;
      serialNumber?: string;
    }>;
  }): Promise<WebUsbDevice>;
  getDevices(): Promise<WebUsbDevice[]>;
}
/** navigator.usb where there is one (a window or a dedicated worker). */
export declare function webUsb(): WebUsb | undefined;
/**
 * Why WebUSB cannot be used here, or undefined: no navigator.usb (browsers
 * other than Chromium-based ones), not a secure context, or a permissions
 * policy that blocks `usb`.
 */
export declare function webUsbBlocker(): string | undefined;
/** The ids that tell `d` from other devices. */
export declare function webUsbKey(d: WebUsbDevice): UsbDeviceKey;
/** "USB 2e8a:000a Pico" from a device's ids. */
export declare function usbDeviceLabel(d: {
  vendorId: number;
  productId: number;
  productName?: string | null;
}): string;
/** A WebUSB USBDevice as a UsbBackend: attach it with vm.usb.attach(). */
export declare class WebUsbBackend implements UsbBackend {
  readonly device: WebUsbDevice;
  readonly info: UsbBackendInfo;
  constructor(device: WebUsbDevice);
  open(): Promise<void>;
  close(): Promise<void>;
  reset(): Promise<void>;
  selectConfiguration(value: number): Promise<void>;
  claimInterface(n: number): Promise<void>;
  releaseInterface(n: number): Promise<void>;
  selectAlternateInterface(n: number, alt: number): Promise<void>;
  clearHalt(direction: "in" | "out", endpoint: number): Promise<void>;
  controlTransferIn(setup: UsbControlSetup, length: number): Promise<UsbInResult>;
  controlTransferOut(setup: UsbControlSetup, data?: Uint8Array): Promise<UsbOutResult>;
  transferIn(endpoint: number, length: number): Promise<UsbInResult>;
  transferOut(endpoint: number, data: Uint8Array): Promise<UsbOutResult>;
  isochronousTransferIn(endpoint: number, packetLengths: number[]): Promise<UsbIsoInResult>;
  isochronousTransferOut(endpoint: number, data: Uint8Array, packetLengths: number[]): Promise<UsbIsoOutResult>;
  listen(lost: () => void): () => void;
  /** The ids by which the kernel's worker can open this device itself, when no other granted device has them. */
  workerKey(): Promise<UsbDeviceKey | undefined>;
}
/** A WebUSB USBDevice as a UsbBackend (see WebUsbBackend). */
export declare function webUsbBackend(device: WebUsbDevice): WebUsbBackend;
/**
 * In the kernel's worker: the granted device with these ids, as a
 * backend, or undefined when there is none, or more than one, or no
 * navigator.usb here.
 */
export declare function openWebUsbByKey(key: UsbDeviceKey): Promise<UsbBackend | undefined>;
/**
 * The bundled kernel: vmlinux32.wasm with the base initramfs, its command
 * line, the data disk template and the patch to the SMP kernel in custom
 * sections, next to this module (bundlers that understand
 * `new URL(..., import.meta.url)` emit it as an asset).
 */
export declare const bundledKernelUrl: URL;
/**
 * The guest GL renderer (createKernel({ gl: true })): virglrenderer compiled
 * to wasm, an emscripten module with virgl.wasm next to it, both next to
 * this module. Imported only when `gl` asks for it.
 */
export declare const bundledGlUrl: URL;
/**
 * The guest Vulkan renderer's SPIR-V to WGSL translator
 * (createKernel({ vk: true })), next to this module. Fetched only at the
 * guest's first Vulkan instance.
 */
export declare const bundledVkShaderUrl: URL;
/**
 * Load, compile and boot a kernel (default: the bundled one, which boots
 * `distro`, or without one the base shell) and return the running
 * instance. Rejects with a BootError if it cannot start.
 * Memory defaults to autoMemoryMiB() with DEFAULT_MEMORY_FALLBACK_MIB. With
 * `worker: true` the kernel is loaded, compiled and run in a Web Worker and
 * the result is a WorkerKernel (experimental; disks and the network as
 * specs, see WorkerOption).
 */
export declare function createKernel(opts: CreateKernelOptions & {
  worker: true;
}): Promise<WorkerKernel>;
export declare function createKernel(opts?: CreateKernelOptions & {
  worker?: false;
}): Promise<KernelInstance>;
export declare function createKernel(opts?: CreateKernelOptions & WorkerOption): Promise<KernelHandle>;
export { ABS_MAX, ABS_X, ABS_Y, ANSI, ATT_MTU, type AttachOptions, type AudioIn, type AudioInOptions, type AudioInState, type AudioInStats, type AudioOut, type AudioOutOptions, type AudioOutState, type AudioOutStats, BTN_LEFT, BTN_MIDDLE, BTN_RIGHT, BT_RX_WINDOW, BT_TX_WINDOW, BaseDisk, type BlockDevice, type BlockStats, type Bluetooth, type BluetoothBus, type BluetoothController, BluetoothDevice, type BluetoothDeviceOptions, type BluetoothDeviceStats, BluetoothHost, type BluetoothOption, type BluetoothSink, type BluetoothSnapshot, type BluetoothState, type BluetoothStats, BootError, type BootFailStage, type BootProgress, type BootStage, type ByteDuplex, type ByteStream, type BytesSource, CAMERA_CODECS, CAMERA_FOURCC_H264, CAMERA_FOURCC_I420, CAMERA_FOURCC_NV12, CAMERA_FOURCC_YUYV, CAMERA_MAX_FRAME_BYTES, CAPTURE_MAX_S, CAPTURE_TARGET_S, CHUNK_CLOCK, CHUNK_QUEUE_BYTES, CHUNK_QUEUE_MAX, CMD_PORT, type Camera, CameraChunkQueue, type CameraChunkSink, type CameraCodec, type CameraColour, type CameraEncoderStats, type CameraFormat, CameraFrameStore, CameraFramesReader, CameraFramesWriter, CameraHost, type CameraHostOptions, type CameraInStats, type CameraOption, type CameraOptions, type CameraPixelFormat, type CameraSnapshot, type CameraSource, type CameraState, type CameraStats, type CameraStoreStats, type CameraStoredFrame, type CameraStreamFormat, type CameraVideoFrame, type ChunkCounts, ChunkGate, type ChunkRead, ChunkRingReader, ChunkRingWriter, type ClearMovedDataDiskOptions, CommandError, type CommandErrorCode, type CommandsOption, type ConnectOptions, ConsoleRouter, type ConsoleRouterOptions, CowDisk, type CowDiskOptions, type CowDiskStats, type CreateKernelOptions, DEFAULT_DISPLAY_SIZE, DEVICE_SPEC_VERSION, DOM_CODE_TO_LINUX, type DataDiskBackend, type DataDiskInfo, type DataDiskNameOptions, type DataDiskSpec, Deframer, type DeviceKind, type DeviceSnapshots, type DiskBase, DiskInUseError, type DiskSnapshotState, type DiskSpec, type DiskState, type DisplayFrame, DisplayHost, type DisplayHostOptions, type DisplayMode, type DisplayOption, type DisplaySize, type DisplayStats, DistroDisk, type DistroHeader, type DistroIndex, type DistroIndexEntry, type DistroInfo, type DistroSource, type DownloadProgress, EV_ABS, EV_KEY, EV_REL, EV_SYN, type Evdev, type ExecOptions, type ExecResult, type ExitKind, type ExitResult, FAKE_LOOPBACK_CHAR, FAKE_LOOPBACK_SERVICE, FOURCC_XRGB8888, FS_DEFAULT_OWNER, F_DISCARD, F_FLUSH, F_RO, F_WRITE_ZEROES, type FakeCharacteristic, type FakeDescriptor, type FakeGattCall, FakeGattCentral, type FakePeripheral, FakeSerialBackend, type FakeSerialCall, type FakeSerialOptions, type FakeService, FakeUsbBackend, type FakeUsbCall, type FakeUsbOptions, type FetchRoute, type FetchRoutesBackend, type FetchRoutesOptions, type FileDiskSpec, FlushTracker, type Fs, type FsAttr, type FsDirEntry, FsError, type FsFile, type FsFileType, type FsOpenFlags, type FsSetAttr, type FsSource, type FsStatFs, type FsTree, type FsTreeFile, GATT_PROP_BROADCAST, GATT_PROP_EXTENDED, GATT_PROP_INDICATE, GATT_PROP_NOTIFY, GATT_PROP_READ, GATT_PROP_SIGNED_WRITE, GATT_PROP_WRITE, GATT_PROP_WRITE_NO_RESPONSE, GL_FORWARDER, GL_PORT, type GattCentral, type GattCharacteristicInfo, type GattConnection, type GattDescriptorInfo, type GattDeviceInfo, GattError, type GattErrorKind, type GattPath, type GattServiceInfo, GlHost, type GlOption, type GlOptions, type GlRendererStatus, type GlStats, type GuestConnect, type GuestSocket, H264Pattern, type H264PatternOptions, type H264Profile, H264_PROFILES, H4Framer, H4StreamController, type H4StreamControllerOptions, HOLD_CLOCK_LAG_MS, HTTP_MAX_HEADER_BYTES, type HostCommand, type HostCommandContext, type HostCommandResult, HttpBase, type HttpBaseOptions, type HttpBaseStats, type HttpDiskOptions, type HttpDiskSpec, IMPORTANT, INPUT_KEYBOARD, INPUT_MOUSE, INPUT_TABLET, IRQ_BT, IRQ_SERIAL, IRQ_SYNC, IRQ_USB, type IdbStoreOptions, type InlineShmFile, InputHost, type InputHostOptions, type InputState, type InputStats, type InstanceStats, JitHost, type JitHostOptions, type JitStats, KSTAMP, KWSPARSE_MAGIC, Kernel, type KernelConfig, type KernelHandle, KernelInstance, type KernelLineInfo, type KernelSnapshot, type KernelSource, type KernelStats, type KernelTransport, type KwemuStats, type KwsparseImage, type LoadOptions, MUX, type MaybePromise, MemoryFs, type MemoryFsChange, type MemoryStage, type MigrateDataDiskOptions, type Mount, MountError, type MountErrorCode, type MountOptions, type MountSpec, type MountStats, type MountsOption, type NetBackend, type NetBackendSpec, type NetConnection, type NetConnectionEvents, type NetDevice, type NetSpec, NetStack, type NetStackOptions, type NetStats, type NetTunnel, type NetTunnelConfig, type NetTunnelResolver, type NetTunnelStats, OPFS_EXTENT, type OpenDataDiskOptions, OpfsDisk, type OpfsDiskDir, type OpfsDiskOptions, type OpfsDiskStats, type OpfsFormat, type OpfsHeader, type OpfsSyncFile, type OverlayStore, PROFILE_ANON, PROFILE_UNKNOWN, type PatternSourceOptions, type PipeOptions, type PlaneLayout, type ProfileCpu, type ProfileFile, type ProfileFileReader, type ProfileOptions, type ProfilePage, type ProfileProcPage, type ProfileReport, type ProfileRow, type ProfileSite, type ProfileSymbol, type ProfileTier, type Pty, type PtyEnd, PtyError, type PtyErrorCode, type PtyOptions, type PtySize, REL_WHEEL, REL_X, REL_Y, RemoteTunnel, SCAN_REPEAT_MS, SERIAL_MAX_PORTS, SHM_PAGE_SIZE, SNAPSHOT_COMMIT_TIMEOUT_MS, SOUND_FORMAT_S16_LE, SOUND_FORMAT_U8, type SamplerHandle, type SamplerInit, type Serial, type SerialBackend, type SerialBackendInfo, type SerialConfig, SerialDevice, type SerialDeviceOptions, type SerialDeviceStats, SerialHost, type SerialInputSignals, type SerialOption, type SerialOutputSignals, type SerialPhase, type SerialPortState, type SerialSnapshot, type SerialStats, type Shm, type ShmBackend, type ShmCall, type ShmCallResult, ShmClient, type ShmCloseReason, ShmDevice, type ShmDeviceOptions, type ShmDeviceStats, ShmError, type ShmFile, ShmInPlace, type ShmInfo, type ShmLocal, type ShmPlace, ShmShareServer, type ShmStats, type SkippedDisk, SnapshotCommitError, type SnapshotHoldDecision, type SnapshotOptions, type SoundChunk, type SoundEvent, type SoundFormat, SoundHost, type SoundHostOptions, type SoundInOption, SoundInQueue, SoundInRingReader, SoundInRingWriter, type SoundInStats, type SoundOption, SoundRingReader, type SoundRingRecord, SoundRingWriter, type SoundSink, type SoundSource, type SoundState, type SoundStats, SparseBase, type SpawnOptions, type StoreIndex, StreamHost, type StreamHostStats, type Subprocess, type SupportReport, TTY_DETACH_TIMEOUT, TTY_FEATURE_CONNECT, TTY_FEATURE_DETACH, TTY_FEATURE_PIPES, TTY_FEATURE_USER, TTY_PORT, TTY_SIGNALS, TTY_VERSION, TUNNEL_MTU, type TailscaleClient, type TailscaleClientOptions, type ControlState as TailscaleControlState, type TailscaleEvent, type TailscaleExitNodeStatus, type TailscaleExitStatus, type TailscalePeerStatus, type TailscaleRegionStatus, type TailscaleSpec, type TailscaleState, type TailscaleStats, type TailscaleStatus, type TtyFrame, TtyFrameParser, type TtySessionSnapshot, USB_DEFAULT_PORTS, USB_MAX_PORTS, USB_PROTECTED_CLASSES, type Usb, type UsbAttachOptions, type UsbBackend, type UsbBackendInfo, type UsbConfigInfo, type UsbControlSetup, UsbDevice, type UsbDeviceKey, type UsbDeviceStats, type UsbEndpointInfo, UsbHost, type UsbInResult, type UsbIsoInResult, type UsbIsoOutResult, type UsbOption, type UsbOutResult, type UsbPhase, type UsbPortState, type UsbSnapshot, type UsbSpeed, type UsbStats, type UsbTransferStatus, type UserMediaResult, VA_PORT, VK_PORT, VSOCK_GUEST_CID, VSOCK_HEADER_SIZE, VSOCK_HOST_CID, type VaContextStats, VaHost, type VaOption, type VaOptions, type VaStats, type VaStatus, type VirglTotals, type VirtualLeActivity, VirtualLeController, type VirtualLeOptions, type VirtualLeStats, type VkExternalRef, type VkGpuAdapter, type VkGpuDevice, VkHost, type VkOption, type VkOptions, type VkRendererStatus, type VkStats, type Vsock, type VsockConnection, VsockDevice, type VsockDeviceOptions, type VsockDeviceStats, VsockError, type VsockHeader, VsockHost, type VsockHostOptions, type VsockListener, type VsockOption, type VsockStats, type VtestRenderer, WASI_EXEC_PORT, type WasiExecOptions, type WasiExecServer, type WasiExecStats, type WebBluetooth, type WebBluetoothCentralOptions, type WebBluetoothDevice, type WebSerial, type WebSerialBackendOptions, type WebSerialPort, type WebUsb, type WebUsbDevice, type WispBackend, type WispBackendOptions, WorkerKernel, type WorkerKernelOptions, type WorkerOption, ZERO_BLOCK, ZeroBase, advertisingData, attachPty, avccToAnnexB, blackFrame, bundledBoot, cameraCompressed, cameraFourcc, cameraFrameBytes, cameraInitBits, cameraPixelFormat, canonicalUuid, checkJspi, checkSupport, connectGuest, convertPcm, createCameraFrames, createChunkRing, createSoundInRing, createSoundRing, createTailscaleClient, decodeKwsparse, decodeSerialConfig, decodeSnapshot, decodeVsockHeader, deriveSpeed, deviceAddress, domButtonToLinux, domCodeToLinux, download, encodeKwsparse, encodeSerialConfig, encodeSnapshot, encodeTtyAttach, encodeTtyFrame, encodeTtyOpen, encodeTtyResize, encodeVsockPacket, execSubprocess, fakeDemoPeripheral, fetchOver, fetchRoutes, filterConfig, floatToPcm, formatAddress, formatProfile, frame, frameToPpm, gunzipIfNeeded, gzipBlob, h264Codec, h264Level, h4Length, inlineShm, ip4, ip4str, isDiskSpec, isNetSpec, isZeroBlock, jitSimd, kwsparseHeader, loadBytes, loadKernelModule, loadTailscale, moduleIsMemory64, nalTypes, nalUnits, parameterSets, parseAddress, parseConfig, patternSource, pcmToFloat32, probeDistro, randomControllerAddress, readDistroHeader, readKwsparse, rgbaToI420, rgbaToNv12, rgbaToYuyv, sharedMemoryAvailable, shortUuid, snapshotCpuMismatch, snapshotDeviceMismatch, snapshotDiskMismatch, spawnPty, spawnSubprocess, symbolizeProfile, testPattern, wavHeader, wispBackend, withParameterSets, xrgbToRgba, yuv420To };