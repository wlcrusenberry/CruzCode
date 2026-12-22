// The first screen. CruzCode replaces this with your app.
import { StatusBar } from 'expo-status-bar';
import { StyleSheet, Text } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { colors } from './src/theme';

export default function App() {
  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.screen}>
        <Text style={styles.title}>__APP_NAME__</Text>
        <Text style={styles.text}>Describe your app in the chat and it appears here.</Text>
        <StatusBar style="auto" />
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 8, backgroundColor: colors.background },
  title: { fontSize: 24, fontWeight: '600', color: colors.text },
  text: { fontSize: 16, textAlign: 'center', color: colors.muted },
});
