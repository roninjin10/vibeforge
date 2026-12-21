use std::{io::{self, BufRead}, time::Instant};

fn entry(i: i32, j: i32) -> f64 {
    let k = i + j;
    1.0 / (k * (k + 1) / 2 + i + 1) as f64
}

fn multiply(v: &[f64], out: &mut [f64], transpose: bool) {
    for (i, dst) in out.iter_mut().enumerate() {
        let i = i as i32;
        let mut sum = 0.0;
        for (j, &value) in v.iter().enumerate() {
            let j = j as i32;
            sum += value * if transpose { entry(j, i) } else { entry(i, j) };
        }
        *dst = sum;
    }
}

fn spectral(n: usize) -> f64 {
    let mut u = vec![1.0; n];
    let mut v = vec![0.0; n];
    let mut tmp = vec![0.0; n];
    for _ in 0..10 {
        multiply(&u, &mut tmp, false);
        multiply(&tmp, &mut v, true);
        multiply(&v, &mut tmp, false);
        multiply(&tmp, &mut u, true);
    }
    let (mut uv, mut vv) = (0.0, 0.0);
    for i in 0..n {
        uv += u[i] * v[i];
        vv += v[i] * v[i];
    }
    (uv / vv).sqrt()
}

fn fannkuch(n: usize) -> (i32, i32) {
    let mut perm: Vec<i32> = (0..n as i32).collect();
    let mut work = vec![0; n];
    let mut count = vec![0; n];
    let (mut checksum, mut maximum, mut sign) = (0, 0, 1);
    loop {
        work.copy_from_slice(&perm);
        let mut flips = 0;
        while work[0] != 0 {
            let b = work[0] as usize;
            work[..=b].reverse();
            flips += 1;
        }
        maximum = maximum.max(flips);
        checksum += sign * flips;
        sign = -sign;
        let mut r = 1;
        while r < n {
            perm[..=r].rotate_left(1);
            count[r] += 1;
            if count[r] <= r { break; }
            count[r] = 0;
            r += 1;
        }
        if r == n { return (checksum, maximum); }
    }
}

fn main() {
    let mut pixels = Vec::new();
    for line in io::stdin().lock().lines() {
        let line = line.unwrap();
        let (task, size) = line.split_once(' ').unwrap();
        let n: usize = size.parse().unwrap();
        assert!(n > 0);
        match task {
            "spectral" if n <= 5500 => {
                let start = Instant::now();
                let answer = spectral(n);
                println!("{} {:.9}", start.elapsed().as_secs_f64() * 1000.0, answer);
            }
            "fannkuch" if n <= 12 => {
                let start = Instant::now();
                let (sum, flips) = fannkuch(n);
                println!("{} {} {}", start.elapsed().as_secs_f64() * 1000.0, sum, flips);
            }
            "pixels" if n <= 16777216 => {
                pixels.resize(n, 0u32);
                for (i, x) in pixels.iter_mut().enumerate() {
                    *x = (i as u32).wrapping_mul(1664525).wrapping_add(1013904223);
                }
                let start = Instant::now();
                for x in &mut pixels {
                    *x = (*x & 0xff00ff00) | ((*x & 255) << 16) | ((*x >> 16) & 255);
                }
                let elapsed = start.elapsed().as_secs_f64() * 1000.0;
                let sum = pixels.iter().fold(0u32, |s,x| s.wrapping_mul(31).wrapping_add(*x));
                println!("{} {}", elapsed, sum);
            }
            _ => panic!("invalid task or size"),
        }
    }
}
