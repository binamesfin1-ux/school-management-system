# Bundled phone detector model

`ssdlite_mobilenet_v2` is the COCO-SSD object-detection model used by the
hidden camera monitor in the exam shell. It is bundled so a lab PC does not need
internet access and the camera does not depend on a third-party CDN.

- Source: https://github.com/tensorflow/tfjs-models/tree/master/coco-ssd
- Weights: https://storage.googleapis.com/tfjs-models/savedmodel/ssdlite_mobilenet_v2/
- License: Apache License 2.0 (Google/TensorFlow.js models)

The model detects the COCO class `cell phone`. It runs locally in
`desktop/src/camera-preload.js`; video frames are never streamed or stored. A
still image is captured only after the same phone is detected in two consecutive
frames, and that image is attached to the student's invigilator report.

To refresh the model, download `model.json` and every shard listed in its
`weightsManifest` into this directory. The shell serves the files through the
`exam-model://` protocol and does not load them from the network.
