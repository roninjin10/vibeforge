define i32 @mix(i32 noundef %x, i32 noundef %y) {
  %a = xor i32 %x, %y
  %b = xor i32 %a, %y
  %c = add i32 %b, 0
  ret i32 %c
}
