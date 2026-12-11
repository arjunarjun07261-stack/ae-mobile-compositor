#include "compositor_engine.hpp"

#include <cmath>

namespace ae_mobile {

namespace {
constexpr double kPi = 3.14159265358979323846;

double hash1(double n) {
  double s = std::sin(n * 127.1 + 311.7) * 43758.5453123;
  return s - std::floor(s);
}

double smooth_noise_1d(double x) {
  double i = std::floor(x);
  double f = x - i;
  double u = f * f * (3.0 - 2.0 * f);
  double a = hash1(i);
  double b = hash1(i + 1.0);
  return (a * (1.0 - u) + b * u) * 2.0 - 1.0;
}
}  // namespace

Mat3 identity_mat3() {
  return {1.0f, 0.0f, 0.0f,
          0.0f, 1.0f, 0.0f,
          0.0f, 0.0f, 1.0f};
}

Mat3 build_local_matrix(Vec2 pos, Vec2 scale_pct, float rotation_deg, Vec2 anchor) {
  double rad = static_cast<double>(rotation_deg) * (kPi / 180.0);
  float c = static_cast<float>(std::cos(rad));
  float s = static_cast<float>(std::sin(rad));
  float sx = scale_pct.x / 100.0f;
  float sy = scale_pct.y / 100.0f;

  float r00 = c * sx;
  float r01 = -s * sy;
  float r10 = s * sx;
  float r11 = c * sy;

  float tx = pos.x - (r00 * anchor.x + r01 * anchor.y);
  float ty = pos.y - (r10 * anchor.x + r11 * anchor.y);

  return {r00, r10, 0.0f,
          r01, r11, 0.0f,
          tx,  ty,  1.0f};
}

Mat3 multiply_mat3(const Mat3& a, const Mat3& b) {
  Mat3 out{};
  for (int col = 0; col < 3; ++col) {
    for (int row = 0; row < 3; ++row) {
      out[col * 3 + row] =
          a[0 * 3 + row] * b[col * 3 + 0] +
          a[1 * 3 + row] * b[col * 3 + 1] +
          a[2 * 3 + row] * b[col * 3 + 2];
    }
  }
  return out;
}

Vec2 transform_point(const Mat3& m, Vec2 p) {
  return {
      m[0] * p.x + m[3] * p.y + m[6],
      m[1] * p.x + m[4] * p.y + m[7],
  };
}

double eval_wiggle_deterministic(double time_sec, double freq, double amp, int32_t seed) {
  double phase = time_sec * freq + static_cast<double>(seed) * 13.7;
  return smooth_noise_1d(phase) * amp;
}

}  // namespace ae_mobile

#ifdef __ANDROID__
#include <jni.h>

extern "C" JNIEXPORT jstring JNICALL
Java_com_aemobile_compositor_CompositorBridge_nativeEngineInfo(JNIEnv* env, jobject /*thiz*/) {
  return env->NewStringUTF("ae-mobile-compositor C++20 NDK Core (Vulkan/MediaCodec ready)");
}

extern "C" JNIEXPORT jdouble JNICALL
Java_com_aemobile_compositor_CompositorBridge_nativeEvalWiggle(
    JNIEnv* /*env*/, jobject /*thiz*/, jdouble time_sec, jdouble freq, jdouble amp, jint seed) {
  return ae_mobile::eval_wiggle_deterministic(time_sec, freq, amp, seed);
}
#endif
