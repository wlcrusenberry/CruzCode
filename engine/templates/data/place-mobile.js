// Where the data lives and where the sign-in is kept (phone). Written by CruzCode; the app uses ./data.js.
import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import { Platform } from 'react-native';

export function baseUrl() {
  if (process.env.EXPO_PUBLIC_DATA_URL) return process.env.EXPO_PUBLIC_DATA_URL;
  if (Platform.OS === 'web') return location.origin;
  return `http://${Constants.expoConfig?.hostUri ?? ''}`; // trying it on a phone: the computer running CruzCode
}
export const load = (key) => AsyncStorage.getItem(key);
export const save = (key, value) => (value === null ? AsyncStorage.removeItem(key) : AsyncStorage.setItem(key, value));
