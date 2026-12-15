package s60tube;

/**
 * Giu den man hinh sang khi xem phim.
 *
 * Khong dung Display.flashBacklight(): tren E72 no lam den NHAY (sang toi lien
 * tuc) chu khong giu sang. Nokia co DeviceControl.setLights(0, 100) — bat den
 * toi muc thuong, may tu tat lai sau thoi gian cho cua may, nen phai goi lai
 * deu. May khong phai Nokia (BlackBerry...) khong co lop nay: kiem bang
 * Class.forName truoc, va chi goi trong lop rieng NokiaLights de may kia khong
 * bao gio phai nap toi no.
 */
final class Lights {

    private static final boolean NOKIA = detect();

    private Lights() {
    }

    private static boolean detect() {
        try {
            Class.forName("com.nokia.mid.ui.DeviceControl");
            return true;
        } catch (Throwable e) {
            return false;
        }
    }

    static void keepOn() {
        if (!NOKIA) {
            return;
        }
        try {
            NokiaLights.on();
        } catch (Throwable ignored) {
            // may khong cho dieu khien den thi thoi
        }
    }
}

/** Chi nap khi da biet may co com.nokia.mid.ui.DeviceControl. */
final class NokiaLights {

    private NokiaLights() {
    }

    static void on() {
        com.nokia.mid.ui.DeviceControl.setLights(0, 100);
    }
}
