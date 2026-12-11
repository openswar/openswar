// SPDX-License-Identifier: AGPL-3.0-or-later
//! G.711 decoding (ITU-T G.711): 8-bit μ-law and A-law samples to linear PCM in [-1, 1].

/// One μ-law byte to a sample.
pub fn mulaw(byte: u8) -> f32 {
    let u = !byte;
    let sign = u & 0x80;
    let exponent = (u >> 4) & 0x07;
    let mantissa = i32::from(u & 0x0f);
    let magnitude = (((mantissa << 3) + 0x84) << exponent) - 0x84;
    let value = if sign != 0 { -magnitude } else { magnitude };
    value as f32 / 32768.0
}

/// One A-law byte to a sample.
pub fn alaw(byte: u8) -> f32 {
    let a = byte ^ 0x55;
    let sign = a & 0x80;
    let exponent = (a >> 4) & 0x07;
    let mantissa = i32::from(a & 0x0f);
    let magnitude = if exponent == 0 {
        (mantissa << 4) + 8
    } else {
        ((mantissa << 4) + 0x108) << (exponent - 1)
    };
    // In A-law a set sign bit means positive.
    let value = if sign != 0 { magnitude } else { -magnitude };
    value as f32 / 32768.0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pcm(sample: f32) -> i32 {
        (sample * 32768.0).round() as i32
    }

    #[test]
    fn mulaw_matches_the_reference_table() {
        // Silence, and the extremes of the reference decoder (Sun g711.c).
        assert_eq!(pcm(mulaw(0xff)), 0);
        assert_eq!(pcm(mulaw(0x7f)), 0);
        assert_eq!(pcm(mulaw(0x00)), -32124);
        assert_eq!(pcm(mulaw(0x80)), 32124);
        assert_eq!(pcm(mulaw(0xf0)), 120);
        assert_eq!(pcm(mulaw(0x70)), -120);
    }

    #[test]
    fn alaw_matches_the_reference_table() {
        assert_eq!(pcm(alaw(0xd5)), 8);
        assert_eq!(pcm(alaw(0x55)), -8);
        assert_eq!(pcm(alaw(0xaa)), 32256);
        assert_eq!(pcm(alaw(0x2a)), -32256);
    }

    #[test]
    fn decoding_is_monotonic_in_magnitude() {
        // Positive μ-law codes 0xff..0x80 grow in magnitude as the code falls.
        let values: Vec<i32> = (0x80..=0xffu8).rev().map(|b| pcm(mulaw(b))).collect();
        assert!(values.windows(2).all(|w| w[0] <= w[1]));
    }
}
