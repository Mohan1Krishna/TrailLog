import { Alert, Modal, Pressable, Text, TextInput, View } from "react-native";
import { setToxiproxyEnabled, setToxiproxySpeed } from "../../toxiproxy";
import { styles } from "../styles";

type Props = {
  visible: boolean;
  speedInput: string;
  onSpeedInputChange: (value: string) => void;
  onCancel: () => void;
  onApplied: () => void;
};

export function SpeedPrompt({
  visible,
  speedInput,
  onSpeedInputChange,
  onCancel,
  onApplied,
}: Props) {
  return (
    <Modal visible={visible} transparent animationType="fade">
      <View style={styles.promptBackdrop}>
        <View style={styles.promptCard}>
          <Text style={styles.panelTitle}>Network speed</Text>
          <Text style={styles.panelLine}>Enter the Toxiproxy speed in KB/s.</Text>
          <TextInput
            value={speedInput}
            onChangeText={onSpeedInputChange}
            keyboardType="number-pad"
            placeholder="KB/s"
            placeholderTextColor="#8a8178"
            style={styles.input}
          />
          <View style={styles.row}>
            <Pressable style={styles.promptCancel} onPress={onCancel}>
              <Text style={styles.routeButtonText}>Cancel</Text>
            </Pressable>
            <Pressable
              style={styles.promptApply}
              onPress={() => {
                const rate = Number(speedInput);
                if (!Number.isFinite(rate) || rate <= 0) {
                  Alert.alert("Enter a speed greater than 0 KB/s");
                  return;
                }
                void (async () => {
                  try {
                    await setToxiproxySpeed(rate);
                    setToxiproxyEnabled(true);
                    onApplied();
                  } catch (error) {
                    Alert.alert(
                      "Could not set Toxiproxy speed",
                      error instanceof Error ? error.message : String(error)
                    );
                  }
                })();
              }}
            >
              <Text style={styles.primaryButtonText}>Apply</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}
