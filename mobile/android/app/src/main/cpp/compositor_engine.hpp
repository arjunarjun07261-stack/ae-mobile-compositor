#pragma once

#include <array>
#include <cstdint>

namespace ae_mobile {

struct Vec2 {
  float x = 0.0f;
  float y = 0.0f;
};

using Mat3 = std::array<float, 9>;

Mat3 identity_mat3();
Mat3 build_local_matrix(Vec2 pos, Vec2 scale_pct, float rotation_deg, Vec2 anchor);
Mat3 multiply_mat3(const Mat3& a, const Mat3& b);
Vec2 transform_point(const Mat3& m, Vec2 p);

double eval_wiggle_deterministic(double time_sec, double freq, double amp, int32_t seed);

}  // namespace ae_mobile
