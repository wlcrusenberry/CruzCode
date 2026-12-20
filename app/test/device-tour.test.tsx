// Device detection, the guided tour and the phone QR code.
import { describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { detectDevice, usesDrawer } from '../src/lib/device';
import { Tour, TOUR_STEPS, startTour, tourDone } from '../src/components/Tour';
import { QrCode } from '../src/components/Devices';
import { useStore } from '../src/store';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const IPAD = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
const ANDROID_TAB = 'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';

describe('device detection', () => {
  it('tells phones, tablets and computers apart', () => {
    expect(detectDevice(390, IPHONE, true, 5)).toBe('phone');
    expect(detectDevice(932, IPHONE, true, 5)).toBe('phone'); // a phone on its side is still a phone
    expect(detectDevice(1024, IPAD, true, 5)).toBe('tablet'); // iPadOS says "Macintosh"
    expect(detectDevice(1366, IPAD, true, 5)).toBe('tablet');
    expect(detectDevice(800, ANDROID_TAB, true, 10)).toBe('tablet');
    expect(detectDevice(1440, MAC, false, 0)).toBe('desktop');
    expect(detectDevice(500, MAC, false, 0)).toBe('phone'); // a narrow window gets the phone layout
    expect(detectDevice(900, MAC, false, 0)).toBe('tablet');
    expect(usesDrawer('phone', 932)).toBe(true);
    expect(usesDrawer('tablet', 820)).toBe(true);
    expect(usesDrawer('tablet', 1366)).toBe(false);
    expect(usesDrawer('desktop', 1440)).toBe(false);
  });
});

describe('tour', () => {
  it('walks through every step and remembers it was done', async () => {
    localStorage.removeItem('cruz.tourDone');
    document.body.innerHTML = '';
    render(<Tour />);
    act(() => startTour());
    expect(screen.getByText('Welcome to Cruz-Vibe')).toBeTruthy();
    fireEvent.click(screen.getByText('Show me'));
    for (let i = 1; i < TOUR_STEPS.length - 1; i++) {
      expect(screen.getByText(TOUR_STEPS[i].title)).toBeTruthy();
      fireEvent.click(screen.getByText('Next'));
    }
    expect(screen.getByText('You’re all set')).toBeTruthy();
    fireEvent.click(screen.getByText('Done'));
    expect(useStore.getState().tour).toBe(false);
    expect(tourDone()).toBe(true);
  });

  it('Escape ends it; arrow keys move', () => {
    render(<Tour />);
    act(() => startTour());
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(screen.getByText(TOUR_STEPS[1].title)).toBeTruthy();
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(screen.getByText('Welcome to Cruz-Vibe')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(useStore.getState().tour).toBe(false);
  });
});

describe('QR code', () => {
  it('draws a scannable code for the link', () => {
    const { container } = render(<QrCode text="http://192.168.1.20:47830/?token=abc" />);
    const d = container.querySelector('path')!.getAttribute('d')!;
    expect(d.split('M').length).toBeGreaterThan(200);
  });
});
