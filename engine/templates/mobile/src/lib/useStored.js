import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useRef, useState } from 'react';

/** Like useState, but the value is kept on the phone: it is still there after closing the app.
 *  const [items, setItems, ready] = useStored('items', []);  ready is false until the saved value has been read. */
export function useStored(key, initial) {
  const [value, setValue] = useState(initial);
  const [ready, setReady] = useState(false);
  const changed = useRef(false);
  useEffect(() => {
    AsyncStorage.getItem(key)
      .then((saved) => saved !== null && !changed.current && setValue(JSON.parse(saved)))
      .catch(() => {})
      .finally(() => setReady(true));
  }, [key]);
  useEffect(() => {
    if (ready) AsyncStorage.setItem(key, JSON.stringify(value)).catch(() => {});
  }, [key, value, ready]);
  const set = (next) => {
    changed.current = true;
    setValue(next);
  };
  return [value, set, ready];
}
