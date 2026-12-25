package io.github.krishnakantnagina.pdfeditor;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Register before super.onCreate, which builds the bridge.
        registerPlugin(OpenedFilePlugin.class);
        super.onCreate(savedInstanceState);
    }
}
