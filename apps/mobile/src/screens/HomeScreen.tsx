import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, FlatList, SafeAreaView, Text, View } from "react-native";
import * as ImagePicker from "expo-image-picker";
import { apiUrlForRoute } from "../network/route";
import { pingServer } from "../network/health";
import { fetchRemoteConfig } from "../network/remoteConfig";
import { subscribeOnline } from "../network/connectivity";
import { setToxiproxyEnabled, setToxiproxySpeed } from "../toxiproxy";
import { enqueuePhoto } from "../queue/enqueue";
import { nextUpload, uploadQueuedItem } from "../queue/worker";
import { listQueue, updateQueueItem } from "../storage/queueDb";
import type { QueueItem } from "../queue/types";
import { CapturePanel } from "./components/CapturePanel";
import { NetworkPanel } from "./components/NetworkPanel";
import { QueueCard } from "./components/QueueCard";
import { SpeedPrompt } from "./components/SpeedPrompt";
import { styles } from "./styles";

export function HomeScreen() {
  const [caption, setCaption] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const [sizes, setSizes] = useState<{ original: number; compressed: number } | null>(null);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [useToxiproxy, setUseToxiproxy] = useState(false);
  const [toxiproxyToggle, setToxiproxyToggle] = useState(false);
  const [speedPrompt, setSpeedPrompt] = useState(false);
  const [speedInput, setSpeedInput] = useState("12");
  const apiUrl = apiUrlForRoute(toxiproxyToggle && useToxiproxy);
  const [online, setOnline] = useState(true);
  const [serverOk, setServerOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [speedBps, setSpeedBps] = useState(0);
  const [sessionBytes, setSessionBytes] = useState(0);
  const [retryCount, setRetryCount] = useState(0);
  const workerLock = useRef(false);
  const stopRef = useRef(false);
  const lastProgress = useRef<{ t: number; bytes: number }>({ t: Date.now(), bytes: 0 });

  const refreshQueue = useCallback(async () => {
    const items = await listQueue();
    setQueue(items);
    setRetryCount(items.reduce((sum, item) => sum + item.retryCount, 0));
  }, []);

  const checkServer = useCallback(async (url: string) => {
    const ok = await pingServer(url);
    setServerOk(ok);
    return ok;
  }, []);

  const refreshRemoteConfig = useCallback(async () => {
    const config = await fetchRemoteConfig();
    setToxiproxyToggle(config.toxiproxyToggle);
    if (!config.toxiproxyToggle) {
      setSpeedPrompt(false);
      setUseToxiproxy(false);
      setToxiproxyEnabled(false);
    }
    return config.toxiproxyToggle;
  }, []);

  const drainQueue = useCallback(async () => {
    if (workerLock.current) return;
    workerLock.current = true;
    stopRef.current = false;
    try {
      while (!stopRef.current) {
        const next = await nextUpload();
        if (!next) break;
        const healthy = online && (await checkServer(apiUrl));
        if (!healthy) break;
        try {
          await uploadQueuedItem(
            next,
            apiUrl,
            (bytesSent) => {
              const now = Date.now();
              const dt = Math.max(1, now - lastProgress.current.t) / 1000;
              const delta = Math.max(0, bytesSent - lastProgress.current.bytes);
              setSpeedBps(delta / dt);
              setSessionBytes((value) => value + delta);
              lastProgress.current = { t: now, bytes: bytesSent };
              void refreshQueue();
            },
            () => stopRef.current
          );
        } catch {
          // Item is marked failed or queued by the uploader.
        }
        lastProgress.current = { t: Date.now(), bytes: 0 };
        setSpeedBps(0);
        await refreshQueue();
      }
    } finally {
      workerLock.current = false;
    }
  }, [apiUrl, online, checkServer, refreshQueue]);

  useEffect(() => {
    (async () => {
      await refreshQueue();
      await refreshRemoteConfig();
      await checkServer(apiUrl);
    })();
  }, [apiUrl, checkServer, refreshQueue, refreshRemoteConfig]);

  useEffect(() => subscribeOnline(setOnline), []);

  useEffect(() => {
    const id = setInterval(() => {
      void refreshRemoteConfig();
      void checkServer(apiUrl);
      void drainQueue();
    }, 5000);
    void drainQueue();
    return () => clearInterval(id);
  }, [apiUrl, drainQueue, checkServer, refreshRemoteConfig]);

  const onPicked = async (uri: string) => {
    setBusy(true);
    try {
      const stored = await enqueuePhoto(uri, caption);
      setPreview(stored.compressedUri);
      setSizes({ original: stored.originalBytes, compressed: stored.compressedBytes });
      setCaption("");
      await refreshQueue();
      void drainQueue();
    } catch (error) {
      Alert.alert("Could not queue photo", error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const takePhoto = async () => {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) {
      Alert.alert("Camera permission needed");
      return;
    }
    const result = await ImagePicker.launchCameraAsync({ quality: 1 });
    if (!result.canceled && result.assets[0]?.uri) {
      await onPicked(result.assets[0].uri);
    }
  };

  const pickPhoto = async () => {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      Alert.alert("Photo library permission needed");
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      quality: 1,
    });
    if (!result.canceled && result.assets[0]?.uri) {
      await onPicked(result.assets[0].uri);
    }
  };

  const retryFailed = async (item: QueueItem) => {
    await updateQueueItem(item.photoId, { status: "queued", lastError: null });
    await refreshQueue();
    void drainQueue();
  };

  const connectionLabel = useMemo(() => {
    if (!online) return "Offline";
    return serverOk ? "Online" : "Server unreachable";
  }, [online, serverOk]);

  return (
    <SafeAreaView style={styles.safe}>
      <StatusBar style="light" />
      <FlatList
        data={queue}
        keyExtractor={(item) => item.photoId}
        ListHeaderComponent={
          <View>
            <Text style={styles.title}>TrailLog</Text>
            <Text style={styles.subtitle}>Capture, compress, queue, upload.</Text>
            <NetworkPanel
              connectionLabel={connectionLabel}
              speedBps={speedBps}
              sessionBytes={sessionBytes}
              retryCount={retryCount}
              useToxiproxy={useToxiproxy}
              showToxiproxyToggle={toxiproxyToggle}
              onToggleToxiproxy={() => {
                if (!toxiproxyToggle) return;
                if (useToxiproxy) {
                  setToxiproxyEnabled(false);
                  setUseToxiproxy(false);
                  void setToxiproxySpeed(0).catch(() => undefined);
                  return;
                }
                setSpeedPrompt(true);
              }}
            />
            <CapturePanel
              caption={caption}
              busy={busy}
              preview={preview}
              sizes={sizes}
              onCaptionChange={setCaption}
              onTakePhoto={() => void takePhoto()}
              onPickPhoto={() => void pickPhoto()}
            />
            <Text style={styles.queueTitle}>Queue</Text>
          </View>
        }
        renderItem={({ item }) => <QueueCard item={item} onRetry={(failed) => void retryFailed(failed)} />}
        ListEmptyComponent={<Text style={styles.empty}>No photos queued yet.</Text>}
        contentContainerStyle={styles.content}
      />
      <SpeedPrompt
        visible={toxiproxyToggle && speedPrompt}
        speedInput={speedInput}
        onSpeedInputChange={setSpeedInput}
        onCancel={() => setSpeedPrompt(false)}
        onApplied={() => {
          setUseToxiproxy(true);
          setSpeedPrompt(false);
        }}
      />
    </SafeAreaView>
  );
}
